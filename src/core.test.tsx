import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, cleanup } from "@solidjs/testing-library"
import { createTide } from "./core"
import type { TideResult } from "./types"
import { TideProvider } from "./ws"

/** Poll-based wait for a condition using real timers. */
async function waitFor(cond: () => boolean, timeoutMs = 2000, stepMs = 5): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout")
    await new Promise(r => setTimeout(r, stepMs))
  }
}

/** Sleep real ms. */
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe("createTide — staleTime rate-limit", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it("calls fetcher on initial mount", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k", fetcher, staleTime: 100 }))
    await waitFor(() => fetcher.mock.calls.length === 1)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("refresh() within staleTime does NOT call fetcher again", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    let tide!: TideResult<{ n: number }>
    renderHook(() => { tide = createTide({ key: "k", fetcher, staleTime: 100_000 }); return tide })
    await waitFor(() => fetcher.mock.calls.length === 1)

    await tide.refresh() // within 100s staleTime → skip
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(tide.data()).toEqual({ n: 1 })
  })

  it("refresh() after staleTime elapses DOES call fetcher", async () => {
    const fetcher = vi.fn(async () => ({ n: 2 }))
    let tide!: TideResult<{ n: number }>
    renderHook(() => { tide = createTide({ key: "k", fetcher, staleTime: 50 }); return tide })
    await waitFor(() => fetcher.mock.calls.length === 1)

    await sleep(80) // staleTime elapsed
    await tide.refresh()
    await waitFor(() => fetcher.mock.calls.length === 2)
    expect(tide.data()).toEqual({ n: 2 })
  })
})

describe("createTide — refetchOnReconnect (online event)", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it("online event triggers a fetch (default enabled)", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k", fetcher, staleTime: 30 }))
    await waitFor(() => fetcher.mock.calls.length === 1)

    await sleep(120) // leave staleTime window
    const before = fetcher.mock.calls.length
    window.dispatchEvent(new Event("online"))
    await waitFor(() => fetcher.mock.calls.length === before + 1)
  })

  it("online event does NOT refetch when data still fresh", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k", fetcher, staleTime: 100_000 }))
    await waitFor(() => fetcher.mock.calls.length === 1)
    const before = fetcher.mock.calls.length

    window.dispatchEvent(new Event("online")) // still within staleTime
    await sleep(20)
    expect(fetcher).toHaveBeenCalledTimes(before)
  })

  it("refetchOnReconnect:false disables the listener", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k", fetcher, staleTime: 30, refetchOnReconnect: false }))
    await waitFor(() => fetcher.mock.calls.length === 1)
    const before = fetcher.mock.calls.length

    await sleep(120)
    window.dispatchEvent(new Event("online"))
    await sleep(20)
    expect(fetcher).toHaveBeenCalledTimes(before)
  })

  it("cleanup removes the online listener (no leak)", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    const { cleanup: stop } = renderHook(() => createTide({ key: "k", fetcher, staleTime: 30 }))
    await waitFor(() => fetcher.mock.calls.length === 1)

    stop()
    await sleep(120)
    window.dispatchEvent(new Event("online"))
    await sleep(20)
    expect(fetcher).toHaveBeenCalledTimes(1) // only mount fetch
  })
})

describe("createTide — refetchOnFocus (focus event)", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it("focus event triggers a fetch after debounce", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k", fetcher, staleTime: 30 }))
    await waitFor(() => fetcher.mock.calls.length === 1)

    await sleep(60)
    const before = fetcher.mock.calls.length
    window.dispatchEvent(new Event("focus"))
    await waitFor(() => fetcher.mock.calls.length === before + 1, 3000)
  })

  it("rapid focus events collapse to a single fetch (debounced)", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    let tide!: TideResult<{ n: number }>
    renderHook(() => { tide = createTide({ key: "k", fetcher, staleTime: 30 }); return tide })
    await waitFor(() => fetcher.mock.calls.length === 1)

    await sleep(150)
    const before = fetcher.mock.calls.length
    window.dispatchEvent(new Event("focus"))
    window.dispatchEvent(new Event("focus"))
    window.dispatchEvent(new Event("focus"))
    // All three fire within the 500ms debounce window → one fetch, unless another
    // refresh runs concurrently. Assert at least no more than one additional call.
    await new Promise(r => setTimeout(r, 900))
    await waitFor(() => fetcher.mock.calls.length >= before + 1)
    // The debounce prevents >1. (A single fetch may be skipped vs preceding.)
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(before + 1)
    await sleep(200)
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(before + 1)
  })

  it("refetchOnFocus:false disables the listener", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k", fetcher, staleTime: 30, refetchOnFocus: false }))
    await waitFor(() => fetcher.mock.calls.length === 1)
    const before = fetcher.mock.calls.length

    await sleep(150)
    window.dispatchEvent(new Event("focus"))
    await sleep(650) // past debounce + staleTime
    expect(fetcher).toHaveBeenCalledTimes(before)
  })
})

describe("createTide — WS push override", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it("WS push updates data without invoking fetcher", async () => {
    const fetcher = vi.fn(async () => ({ n: 0 }))
    const wrapper = (props: any) => (
      <TideProvider ws={{ url: "ws://test" }}>{props.children}</TideProvider>
    )

    // Stub global WebSocket so TideProvider's connect() doesn't attempt a real socket.
    class MockWS {
      static instances: MockWS[] = []
      readyState = 0
      onopen: (() => void) | null = null
      onmessage: ((e: any) => void) | null = null
      onclose: (() => void) | null = null
      onerror: (() => void) | null = null
      static OPEN = 1
      constructor(url: string) { MockWS.instances.push(this) }
      send() {}
      close() { this.readyState = 3; }
    }
    const origWS = (globalThis as any).WebSocket
    ;(globalThis as any).WebSocket = MockWS

    try {
      const { result } = renderHook(() =>
        createTide<{ n: number }>({
          key: "ws-k",
          fetcher,
          staleTime: 100_000,
          ws: (msg: any) => (msg?.type === "update" ? msg.data : null),
        }),
        { wrapper },
      )
      await waitFor(() => fetcher.mock.calls.length === 1)
      const callsAfterMount = fetcher.mock.calls.length

      const sock = MockWS.instances[0]
      sock.onopen?.()
      sock.onmessage?.({ data: JSON.stringify({ type: "update", data: { n: 99 } }) })

      await waitFor(() => result.data()?.n === 99)
      expect(fetcher).toHaveBeenCalledTimes(callsAfterMount)
    } finally {
      ;(globalThis as any).WebSocket = origWS
    }
  })
})
describe("createTide - pollInterval zero & reactive (phase-01)", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it("pollInterval: 0 schedules no interval polling", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k-zero", fetcher, staleTime: 0, pollInterval: 0 }))
    await waitFor(() => fetcher.mock.calls.length === 1)
    await sleep(120)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("reactive pollInterval starts/stops polling and refresh() still works at 0", async () => {
    const { createSignal } = await import("solid-js")
    const [on, setOn] = createSignal(false)
    const fetcher = vi.fn(async () => ({ n: 1 }))
    let tide!: TideResult<{ n: number }>
    renderHook(() => { tide = createTide({ key: "k-react", fetcher, staleTime: 0, pollInterval: () => (on() ? 30 : 0) }); return tide })
    await waitFor(() => fetcher.mock.calls.length === 1)
    await sleep(100)
    expect(fetcher).toHaveBeenCalledTimes(1)

    await tide.refresh() // imperative refresh must work while interval is 0
    await waitFor(() => fetcher.mock.calls.length === 2)

    setOn(true)
    await waitFor(() => fetcher.mock.calls.length >= 4)
    setOn(false)
    const settled = fetcher.mock.calls.length
    await sleep(100)
    expect(fetcher.mock.calls.length).toBe(settled)
  })

  it("visibility return does not resume polling when enabled is false", async () => {
    const fetcher = vi.fn(async () => ({ n: 1 }))
    renderHook(() => createTide({ key: "k-vis", fetcher, staleTime: 0, pollInterval: 30, enabled: () => false }))
    await sleep(50)
    const before = fetcher.mock.calls.length
    Object.defineProperty(document, "hidden", { value: true, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
    Object.defineProperty(document, "hidden", { value: false, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
    await sleep(110)
    expect(fetcher.mock.calls.length).toBe(before)
  })
})

describe("createTide — force refresh & invalidateCache (phase-04)", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it("refresh(true) inside staleTime bypasses lastFetchAt and fetches immediately", async () => {
    let count = 0
    const fetcher = vi.fn(async () => ({ n: ++count }))
    let tide!: TideResult<{ n: number }>
    renderHook(() => { tide = createTide({ key: "k-force", fetcher, staleTime: 100_000 }); return tide })
    await waitFor(() => fetcher.mock.calls.length === 1)
    await sleep(20) // let initial fetch settle and stamp lastFetchAt

    await tide.refresh() // within staleTime -> skipped
    expect(fetcher).toHaveBeenCalledTimes(1)

    await tide.refresh(true) // force=true -> bypasses staleTime
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(tide.data()).toEqual({ n: 2 })
  })

  it("invalidateCache() clears lastFetchAt so subsequent refresh() fetches inside staleTime", async () => {
    const { invalidateCache } = await import("./cache")
    let count = 0
    const fetcher = vi.fn(async () => ({ n: ++count }))
    let tide!: TideResult<{ n: number }>
    renderHook(() => { tide = createTide({ key: "k-inv", fetcher, staleTime: 100_000 }); return tide })
    await waitFor(() => fetcher.mock.calls.length === 1)
    await sleep(20) // let initial fetch settle

    invalidateCache("k-inv")
    await tide.refresh() // lastFetchAt cleared by invalidateCache -> fetches immediately
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(tide.data()).toEqual({ n: 2 })
  })
})

describe("createTide — WS poll floor (cache coherence)", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })
  it("keeps polling at pollFloorMs after WS delivery instead of stopping", async () => {
    const fetcher = vi.fn(async () => ({ n: 0 }))
    const wrapper = (props: any) => <TideProvider ws={{ url: "ws://test" }}>{props.children}</TideProvider>
    class MockWS { static instances: MockWS[] = []; readyState = 0; onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null; static OPEN = 1; constructor(url: string) { MockWS.instances.push(this) } send() {} close() { this.readyState = 3 } }
    const origWS = (globalThis as any).WebSocket; (globalThis as any).WebSocket = MockWS
    try {
      const { result } = renderHook(() => createTide<{ n: number }>({ key: "ws-floor", fetcher, staleTime: 0, pollInterval: 10, pollFloorMs: 40, ws: (msg: any) => msg?.type === "update" ? msg.data : null }), { wrapper })
      await waitFor(() => fetcher.mock.calls.length >= 1)
      const sock = MockWS.instances[0]; sock.onopen?.(); sock.onmessage?.({ data: JSON.stringify({ type: "update", data: { n: 99 } }) })
      await waitFor(() => result.data()?.n === 99)
      const afterWs = fetcher.mock.calls.length
      await waitFor(() => fetcher.mock.calls.length > afterWs, 1000)
      expect(fetcher.mock.calls.length).toBeGreaterThan(afterWs)
    } finally { (globalThis as any).WebSocket = origWS }
  })
})

describe("createTide — SWR race-condition, reactive key & enabled guards", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it("discards stale out-of-order response when reactive key switches mid-flight", async () => {
    const { createSignal } = await import("solid-js")
    const [key, setKey] = createSignal("card-A")
    let resolveA!: (v: { id: string; score: number }) => void
    const fetcher = vi.fn(async () => {
      const k = key()
      if (k === "card-A") {
        return new Promise<{ id: string; score: number }>((res) => { resolveA = res })
      }
      return { id: "card-B", score: 98 }
    })

    let tide!: TideResult<{ id: string; score: number }>
    renderHook(() => {
      tide = createTide({ key, fetcher, persist: false, staleTime: 0, pollInterval: 0 })
      return tide
    })

    await waitFor(() => typeof resolveA === "function")
    // Switch key while card-A fetch is still in-flight
    setKey("card-B")
    await waitFor(() => tide.data()?.id === "card-B")
    expect(tide.data()).toEqual({ id: "card-B", score: 98 })

    // Now resolve the stale card-A promise — must NOT overwrite card-B!
    resolveA({ id: "card-A", score: 90 })
    await sleep(30)
    expect(tide.data()).toEqual({ id: "card-B", score: 98 })
  })

  it("resets stale data on reactive key change even when persist is false", async () => {
    const { createSignal } = await import("solid-js")
    const [key, setKey] = createSignal("k-1")
    let resolveSecond!: (v: { id: string }) => void
    const fetcher = vi.fn(async () => {
      if (key() === "k-1") return { id: "first" }
      return new Promise<{ id: string }>((res) => { resolveSecond = res })
    })

    let tide!: TideResult<{ id: string }>
    renderHook(() => {
      tide = createTide({ key, fetcher, persist: false, staleTime: 0, pollInterval: 0 })
      return tide
    })

    await waitFor(() => tide.data()?.id === "first")
    setKey("k-2")
    // Must immediately clear previous key's data rather than showing stale "first"
    expect(tide.data()).toBeNull()
    expect(tide.loading()).toBe(true)

    resolveSecond({ id: "second" })
    await waitFor(() => tide.data()?.id === "second")
    expect(tide.loading()).toBe(false)
  })

  it("auto-fetches immediately when enabled transitions from false to true", async () => {
    const { createSignal } = await import("solid-js")
    const [enabled, setEnabled] = createSignal(false)
    const fetcher = vi.fn(async () => ({ ok: true }))

    let tide!: TideResult<{ ok: boolean }>
    renderHook(() => {
      tide = createTide({ key: "k-enable-flip", fetcher, enabled, staleTime: 0, pollInterval: 0, persist: false })
      return tide
    })

    await sleep(40)
    expect(fetcher).toHaveBeenCalledTimes(0)

    setEnabled(true)
    await waitFor(() => tide.data()?.ok === true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(tide.data()).toEqual({ ok: true })
  })

  it("throttledCacheWrite persists the latest WS push rather than the first within 500ms", async () => {
    const { readCache } = await import("./cache")
    const fetcher = vi.fn(async () => ({ score: 80 }))
    const wrapper = (props: any) => <TideProvider ws={{ url: "ws://test" }}>{props.children}</TideProvider>
    class MockWS { static instances: MockWS[] = []; readyState = 0; onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null; static OPEN = 1; constructor(url: string) { MockWS.instances.push(this) } send() {} close() { this.readyState = 3 } }
    const origWS = (globalThis as any).WebSocket; (globalThis as any).WebSocket = MockWS
    try {
      const { result } = renderHook(
        () => createTide<{ score: number }>({
          key: "ws-latest-cache",
          fetcher,
          staleTime: 100_000,
          pollInterval: 0,
          ws: (msg: any) => (msg?.type === "score" ? msg.data : null),
        }),
        { wrapper },
      )
      await waitFor(() => fetcher.mock.calls.length === 1)
      const sock = MockWS.instances[0]
      sock.onopen?.()
      sock.onmessage?.({ data: JSON.stringify({ type: "score", data: { score: 90 } }) })
      sock.onmessage?.({ data: JSON.stringify({ type: "score", data: { score: 98 } }) })

      await waitFor(() => result.data()?.score === 98)
      await sleep(600) // wait for 500ms throttled cache flush
      expect(readCache<{ score: number }>("ws-latest-cache")).toEqual({ score: 98 })
    } finally {
      (globalThis as any).WebSocket = origWS
    }
  })

  it("joins concurrent non-forced refresh() calls for the same key instead of self-aborting", async () => {
    const fetcher = vi.fn(async (opts?: { signal?: AbortSignal }) => {
      await sleep(25)
      if (opts?.signal?.aborted) {
        const err = new Error("Aborted")
        err.name = "AbortError"
        throw err
      }
      return { value: 42 }
    })

    let tide!: TideResult<{ value: number }>
    renderHook(() => {
      tide = createTide({ key: "k-concurrent-join", fetcher, staleTime: 0, pollInterval: 0, persist: false })
      return tide
    })

    // Immediately fire a second refresh() in the same tick as mount
    await Promise.all([tide.refresh(), tide.refresh()])
    await waitFor(() => tide.data()?.value === 42)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(tide.data()).toEqual({ value: 42 })
  })
})
