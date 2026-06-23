# Lesson Learned: Gateway Lifecycle Reactivity

> Session: 2026-06-23
> Tide changes: `core.ts` (pause/resume), `types.ts` (interface)
> Frontend changes: `App.tsx` (TideProvider WS setup), `Gateways.tsx` (ws handler, pause/resume)

## The Problem

Gateway Start/Stop/Restart di dashboard menunjukkan 3 masalah sekaligus:

1. **Loading animation misleading** — card tidak locked saat lifecycle operation
2. **Toast muncul tapi UI tidak berubah** — status card stale, tidak sync dengan backend
3. **Delay 5-10 detik** setelah action selesai sampai UI update

Butuh 8 commits dan 3 layer fix (backend route, Tide library, frontend wiring) untuk menyelesaikannya.

---

## Root Causes (dari yang paling tidak obvious)

### 1. WebSocket Handler Selalu Return `null`

```tsx
// BEFORE — bug yang tidak terlihat selama berbulan-bulan
ws: (msg) => {
  return null  // ← WS push dari backend SELALU di-drop
},
```

Backend broadcast `gateway_updated` via WebSocket setiap ada perubahan gateway. Tapi Tide handler selalu return `null` — message masuk, tapi data tidak pernah update. UI rely on HTTP polling 5s yang lambat dan bisa stale.

**Fix:** Extract WS message dan merge ke Tide data array:
```tsx
ws: (msg) => {
  if (msg?.event === "gateway_updated" && msg?.data) {
    const updated = msg.data
    const current = tide.data()
    if (Array.isArray(current)) {
      const idx = current.findIndex((g) => g.name === updated.name)
      if (idx >= 0) {
        const next = [...current]
        next[idx] = { ...next[idx], ...updated }
        return next
      }
    }
  }
  return null
},
```

### 2. TideProvider Tidak Setup di App.tsx

App.tsx tidak wrap aplikasi dengan `<TideProvider>`. Akibatnya:
- WebSocket `/ws/live` **tidak pernah connected**
- Tide purely HTTP polling 5s interval
- Real-time update **tidak jalan**

**Fix:** Wrap App dengan TideProvider:
```tsx
<TideProvider ws={{ url: "/ws/live", topics: ["gateways", "stack", "accounts"] }}>
  <Router>...</Router>
</TideProvider>
```

### 3. Race Condition: Polling Overwrite Optimistic Mutate

Saat user klik Start:
1. Frontend set busy state → card locked
2. Call API → backend start gateway
3. `tide.mutate()` → set optimistic status "starting"
4. **Tide polling 5s trigger** → fetch `/api/gateways/` → dapat status "stopped" (belum boot selesai)
5. **Tide overwrite** → optimistic "starting" jadi "stopped"
6. Card unlock → user lihat "stopped" padahal gateway lagi booting

**Fix:** Add `pause()` / `resume()` ke Tide — block polling selama lifecycle operation:
```ts
function pause() { userPaused = true; stopPolling(); controller?.abort() }
function resume() { userPaused = false; refresh() }
```

### 4. `tide.refresh()` Fire-and-Forget

```tsx
// BEFORE
tide.resume()
tide.refresh()      // ← async, tidak di-await
setBusy(clear)      // ← clear sebelum fetch selesai
```

Busy state di-clear sebelum Tide selesai fetch data terbaru. UI render dengan stale data.

**Fix:** `await` refresh sebelum clear busy:
```tsx
tide.resume()
await tide.refresh()  // ← tunggu fetch selesai
await new Promise(r => setTimeout(r, 300))  // ← grace period untuk WS push
setBusy(clear)
```

### 5. Polling Validation Terlalu Longgar

```tsx
// BEFORE — status "stopped" bisa match padahal PID masih ada
if (expected === "stopped" && gw.status !== "running") return gw
```

Backend set `status: "stopped"` segera setelah kill signal dikirim, tapi **process belum mati**. Polling langsung satisfied, loading berhenti, tapi UI stale.

**Fix:** Require PID state yang konsisten:
```tsx
// running: butuh status DAN PID
if (expected === "running" && gw.status === "running" && gw.pid && gw.pid > 0) return gw
// stopped: butuh status stopped DAN PID hilang
if (expected === "stopped" && gw.status !== "running" && !gw.pid) return gw
```

### 6. Route Restart Tidak Terdaftar

Handler `handleGatewayRestart` ada di line 215, tapi route registration tidak ada. Restart selalu 404.

**Fix:** Add `g.Post("/:profile/restart", handleGatewayRestart)` di route registration.

---

## Lessons Learned

### SolidJS Reactivity

| Lesson | Detail |
|--------|--------|
| **Signal propagation** | `createSignal` di parent harus di-pass sebagai prop eksplisit ke child. Jika child component tidak terima prop, reactivity tidak jalan. |
| **Timing matters** | SolidJS reactivity synchronous — tapi `fetch` async. Jangan clear state sebelum async operation benar-benar selesai. |
| **`createEffect` vs manual** | `createEffect` yang auto-trigger bisa cause double-execution kalau tidak hati-hati. Lebih baik explicit pause/resume dari user action. |
| **Mutate race condition** | Optimistic mutate + background polling = race. Harus pause background activity saat manual mutate. |

### Tide Framework

| Lesson | Detail |
|--------|--------|
| **`ws` handler wajib extract data** | Kalau `ws: (msg) => null`, WebSocket push tidak berguna. Handler harus return data yang akan di-set ke cache. |
| **TideProvider harus ada di App root** | Tanpa provider, WS tidak connect. Tide fallback ke polling — terasa "lambat" tanpa error message. |
| **`pause()`/`resume()` untuk mutation** | Saat manual mutate, pause Tide polling supaya tidak overwrite. Resume + refresh setelah mutation selesai. |
| **`refresh()` returns Promise** | `tide.refresh()` async — harus di-await kalau mau tunggu fetch selesai sebelum update UI. |
| **Topics subscription** | TideProvider subscribe ke topics tertentu. Pastikan backend broadcast ke topic yang sama. |

### Backend-Frontend Contract

| Lesson | Detail |
|--------|--------|
| **WS message format harus match** | Backend broadcast: `{ topic, event, data }`. Tide handler extract `event` dan `data`. Kalau format beda, WS push tidak jalan. |
| **Status field tidak cukup** | `status: "running"` bisa misleading kalau PID belum ready. Validasi harus include PID untuk state yang meaningful. |
| **Graceful shutdown butuh waktu** | Kill signal → process mati → state file update → API reflect stopped. Ini butuh 1-3 detik. Polling harus cover seluruh duration. |
| **Route registration vs handler** | Handler function yang ada ≠ route yang terdaftar. Selalu verify route registration setelah add handler baru. |

---

## The Full Flow (After Fix)

```
User clicks "Stop"
  │
  ├─ setBusy(profile, "stop")        → card locked, overlay visible
  ├─ tide.pause()                    → polling stopped, no overwrite
  ├─ tide.mutate(status="stopping")  → optimistic UI update
  │
  ├─ API call → POST /api/gateways/:profile/stop
  │   └─ Backend: kill process, wait for death, update state
  │
  ├─ pollUntilStatus("stopped")      → poll until status≠running AND pid=null
  │   └─ delays: 500ms, 1s, 1.5s, 2s, 3s... (exponential backoff)
  │
  ├─ tide.resume()                   → polling restarted
  ├─ await tide.refresh()            → fresh fetch from backend
  ├─ wait 300ms                      → grace period for WS push
  │
  ├─ setBusy(null)                   → card unlocked
  └─ Toast: "stop acs-ggfree: stopped (PID —)"
```

Timeline: ~3-5 detik total, tapi user lihat loading overlay selama proses. Card locked sampai state benar-benar converge.

---

## Anti-Patterns to Avoid

1. **`ws: () => null`** — WS push handler yang tidak extract data = useless
2. **No TideProvider** — Tide tanpa WS = pure polling, terasa lambat
3. **Fire-and-forget refresh** — `tide.refresh()` tanpa await = race condition
4. **Clear busy sebelum data converge** — UI unlock dengan stale data
5. **Validate hanya status field** — tanpa PID check, state bisa premature
6. **Handler tanpa route** — function ada tapi tidak terdaftar = 404
