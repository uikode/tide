import { createSignal, createEffect, onMount, onCleanup } from "solid-js"
import type { TideOptions, TideFetcherOptions, TideUrlOptions, TideResult, MaybeReactive } from "./types"
import { readCache, writeCache, cacheAge, onCacheInvalidate } from "./cache"
import { deduped, clearInflight, fetchWithRetry, AuthError } from "./retry"
import { registerPrefetch, unregisterPrefetch } from "./prefetch"
import { useTideWS, useTideWSConnected } from "./ws"
import { devLog } from "./devlog"
import { createUrlFetcher, NOT_MODIFIED } from "./fetcher"
import { contentHash } from "./hash"

/** Resolve a static or reactive value */
function resolve<V>(v: MaybeReactive<V>): V {
  return typeof v === "function" ? (v as () => V)() : v
}

/** Extract nested value by dot-notation path */
function getByPath(obj: any, path: string): any {
  return path.split(".").reduce((acc, key) => acc?.[key], obj) ?? null
}

/**
 * createTide — WebSocket-first, stale-while-revalidate data primitive for SolidJS.
 *
 * 5-layer data flow:
 * 1. sessionStorage cache → instant render (0ms)
 * 2. WebSocket push → real-time updates
 * 3. HTTP SWR fetch → fallback when WS disconnected
 * 4. Retry + Abort → resilient to failures
 * 5. Optimistic UI → instant action feedback
 */
export function createTide<T>(opts: TideFetcherOptions<T>): TideResult<T>
export function createTide<T>(opts: TideUrlOptions<T>): TideResult<T>
export function createTide<T>(opts: TideOptions<T>): TideResult<T> {
  const [data, setData] = createSignal<T | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [refreshing, setRefreshing] = createSignal(false)
  const [stale, setStale] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)

  let controller: AbortController | null = null
  let inflightKey: string | null = null
  let inflightPromise: Promise<void> | null = null
  let fetchSeq = 0 // monotonic counter — guards against stale in-flight responses overwriting newer keys/fetches
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let hiddenAt = 0
  let throttleTimer: ReturnType<typeof setTimeout> | null = null
  let pendingCacheWrite: { key: string; value: T } | null = null
  let stopped = false // set on auth failure — prevents restart
  let lastHash = 0
  let userPaused = false // set by pause() — prevents polling overwrite during mutations
  let lastFetchAt = 0 // ms of last successful fetch/WS push — drives staleTime rate-limit

  // Tracks if WS has actually pushed valid data. Signal (not let) so the polling
  // effect re-runs when it flips — allows restart of polling after WS drop (Patch A).
  const [wsDelivered, setWsDelivered] = createSignal(false)

  let currentKey = resolve(opts.key)
  const staleTime = opts.staleTime ?? 30_000
  const cacheTime = opts.cacheTime ?? 300_000
  const currentPollInterval = () => resolve(opts.pollInterval ?? 10_000)
  const pollFloorMs = opts.pollFloorMs ?? 60_000
  let activePollMs = 0
  const retries = opts.retries ?? 3
  const persist = opts.persist !== false // default true

  let unsubInvalidate = onCacheInvalidate(currentKey, () => {
    lastFetchAt = 0
    lastHash = 0
  })

  // Resolve fetcher: url shorthand → createUrlFetcher, else opts.fetcher
  let currentUrl = "url" in opts && opts.url ? resolve(opts.url!) : null
  let fetcher = currentUrl
    ? createUrlFetcher<T>(currentUrl, {
        transform: opts.transform,
        etag: opts.etag,
        key: currentKey,
      })
    : (opts as TideFetcherOptions<T>).fetcher

  // --- Layer 1: Cache hydration (SYNCHRONOUS — before first render) ---
  if (persist) {
    const cached = readCache<T>(currentKey, cacheTime)
    if (cached !== null) {
      setData(() => cached)
      setStale(true)
      setLoading(false)
      if (opts.hashCompare) lastHash = contentHash(cached)
      // Seed staleTime from cache age — fresh cache (within staleTime) skips mount refetch.
      lastFetchAt = Date.now() - cacheAge(currentKey)
      devLog(currentKey, "CACHE HIT")
    } else {
      devLog(currentKey, "CACHE MISS")
    }
  }

  // Trigger background fetch after mount (non-blocking)
  onMount(() => {
    if (opts.enabled?.() === false) return
    refresh()
  })

  // --- Reactive key/url tracking ---
  if (typeof opts.key === "function" || ("url" in opts && typeof opts.url === "function")) {
    createEffect(() => {
      const newKey = resolve(opts.key)
      const newUrl = "url" in opts && opts.url ? resolve(opts.url!) : null
      if (newKey !== currentKey || newUrl !== currentUrl) {
        // Key or URL changed — abort in-flight request, discard pending cache write for old key
        const prevKey = currentKey
        controller?.abort()
        controller = null
        inflightKey = null
        inflightPromise = null
        clearInflight(prevKey)
        fetchSeq++
        if (throttleTimer) {
          clearTimeout(throttleTimer)
          throttleTimer = null
        }
        pendingCacheWrite = null

        currentKey = newKey
        if (newUrl && newUrl !== currentUrl) {
          currentUrl = newUrl
          fetcher = createUrlFetcher<T>(currentUrl, {
            transform: (opts as TideUrlOptions<T>).transform,
            etag: (opts as TideUrlOptions<T>).etag,
            key: currentKey,
          })
        }
        // Hydrate cache for new key (or reset when persist is disabled so prior key data never leaks)
        if (persist) {
          const cached = readCache<T>(currentKey, cacheTime)
          if (cached !== null) {
            setData(() => cached)
            setStale(true)
            setLoading(false)
          } else {
            setData(() => null)
            setStale(false)
            setLoading(true)
          }
        } else {
          setData(() => null)
          setStale(false)
          setLoading(true)
        }
        lastHash = 0 // reset hash for new key identity
        lastFetchAt = 0 // new key identity — force first fetch regardless of staleTime
        unsubInvalidate()
        unsubInvalidate = onCacheInvalidate(currentKey, () => {
          lastFetchAt = 0
          lastHash = 0
        })
        unregisterPrefetch(prevKey)
        registerPrefetch(currentKey, () => { refresh() })
        refresh(true)
      }
    })
  }

  // --- Layer 2: WebSocket push ---
  const hasWs = !!(opts.ws || opts.wsPath)
  if (hasWs) {
    const wsData = useTideWS()
    createEffect(() => {
      const msg = wsData()
      if (!msg) return
      if (opts.enabled?.() === false) return
      let extracted: T | null = null
      if (opts.wsPath) {
        extracted = getByPath(msg, opts.wsPath)
      } else if (opts.ws) {
        extracted = opts.ws(msg)
      }
      if (extracted !== null) {
        if (opts.hashCompare) {
          const newHash = contentHash(extracted)
          if (newHash === lastHash) return // skip identical
          lastHash = newHash
        }
        setData(() => extracted)
        setStale(false)
        setLoading(false)
        setWsDelivered(true)
        lastFetchAt = Date.now()
        throttledCacheWrite(extracted)
        opts.onSuccess?.(extracted)
        devLog(currentKey, "WS PUSH")
      }
    })
  }

  // --- Layer 3: HTTP SWR fetch ---
  async function refresh(force = false): Promise<void> {
    if (stopped) return
    if (userPaused) return
    if (opts.enabled?.() === false) return
    // staleTime rate-limit: skip revalidation while data is still fresh unless forced.
    if (!force && lastFetchAt > 0 && Date.now() - lastFetchAt < staleTime) {
      setStale(false)
      return
    }
    // If an identical non-forced request for the same key is already in-flight
    // on this instance, join it instead of self-aborting and colliding with deduped().
    if (!force && opts.dedupe !== false && inflightPromise && inflightKey === currentKey) {
      return inflightPromise
    }
    const fetchKey = currentKey
    if (controller) {
      controller.abort()
      clearInflight(inflightKey ?? fetchKey)
    }
    if (force) {
      clearInflight(fetchKey)
    }
    controller = new AbortController()
    const myController = controller
    const seq = ++fetchSeq
    inflightKey = fetchKey
    setRefreshing(true)
    setError(null)

    const doFetch = () => fetchWithRetry(fetcher, retries, myController.signal)
    const fetchFn = opts.dedupe !== false
      ? () => deduped(fetchKey, doFetch)
      : doFetch

    const run = (async () => {
      try {
        const start = Date.now()
        const fresh = await fetchFn()

        // Guard against stale out-of-order response after key change or newer refresh
        if (seq !== fetchSeq || fetchKey !== currentKey) return

        // Handle 304 Not Modified (ETag hit)
        if ((fresh as unknown) === NOT_MODIFIED) {
          lastFetchAt = Date.now()
          setStale(false)
          devLog(fetchKey, "304 NOT MODIFIED")
          return
        }

        // hashCompare: skip update if data identical
        if (opts.hashCompare) {
          const newHash = contentHash(fresh)
          if (newHash === lastHash) {
            lastFetchAt = Date.now()
            setStale(false)
            devLog(fetchKey, "HASH MATCH — skip update")
            return
          }
          lastHash = newHash
        }

        setData(() => fresh)
        lastFetchAt = Date.now()
        setStale(false)
        if (persist) writeCache(fetchKey, fresh)
        opts.onSuccess?.(fresh)
        devLog(fetchKey, "FETCH OK", { ms: Date.now() - start })
      } catch (e: any) {
        if (seq !== fetchSeq || fetchKey !== currentKey) return
        if (e?.name !== "AbortError") {
          if (e?.name === "AuthError") {
            // 401 — stop everything, redirect to login
            stopped = true
            stopPolling()
            controller = null
            if (typeof window !== "undefined" && !window.location.pathname.includes("/login")) {
              window.location.href = "/login"
            }
            return
          }
          setError(e?.message ?? "fetch failed")
          opts.onError?.(e)
          devLog(fetchKey, "FETCH ERROR", e?.message)
        }
      } finally {
        if (seq === fetchSeq) {
          controller = null
          inflightKey = null
          inflightPromise = null
          setRefreshing(false)
          setLoading(false)
        }
      }
    })()

    inflightPromise = run
    return run
  }

  // --- Layer 4: Polling fallback (when WS disconnected) ---
  const wsConnected = hasWs ? useTideWSConnected() : () => false
  const effectivePollInterval = () => {
    const intervalMs = currentPollInterval()
    if (intervalMs <= 0) return intervalMs
    return hasWs && wsConnected() && wsDelivered() && pollFloorMs > 0 ? Math.max(intervalMs, pollFloorMs) : intervalMs
  }

  function startPolling(intervalMs: number) {
    if (intervalMs <= 0 || stopped || userPaused) {
      stopPolling()
      return
    }
    if (pollTimer && activePollMs === intervalMs) return
    stopPolling()
    activePollMs = intervalMs
    pollTimer = setInterval(refresh, intervalMs)
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    activePollMs = 0
  }

  // Patch A: reset wsDelivered on WS disconnect so polling resumes until a fresh push.
  let wasConnected = false
  createEffect(() => {
    const now = wsConnected()
    if (wasConnected && !now) {
      setWsDelivered(false)
    }
    wasConnected = now
  })

  let wasEnabled = opts.enabled ? opts.enabled() : true
  createEffect(() => {
    // Read unconditionally so Solid tracks signals inside a reactive
    // pollInterval function and re-binds the interval when it changes.
    const intervalMs = currentPollInterval()
    const isEnabled = opts.enabled ? opts.enabled() : true
    if (!isEnabled) {
      wasEnabled = false
      stopPolling()
      return
    }
    if (!wasEnabled) {
      wasEnabled = true
      refresh()
    }
    if (hasWs) {
      // WS delivery slows polling to the floor, never stops it: mutation
      // paths without a WS emit must still converge via HTTP.
      startPolling(effectivePollInterval())
    } else {
      // No WS configured — poll at the current interval (<= 0 disables)
      startPolling(intervalMs)
    }
  })

  // --- Layer 5: Visibility / network management ---
  if (opts.pauseOnHidden !== false) {
    const handleVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now()
        stopPolling()
      } else {
        const away = Date.now() - hiddenAt
        if (away > 30_000 && opts.refetchOnFocus !== false) {
          refresh()
        }
        if (opts.enabled?.() !== false) startPolling(effectivePollInterval())
      }
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility)
      onCleanup(() => document.removeEventListener("visibilitychange", handleVisibility))
    }
  }

  // Patch C: refetch when network restored (refetchOnReconnect, default true).
  if (opts.refetchOnReconnect !== false) {
    const onOnline = () => {
      if (typeof document !== "undefined" && document.hidden) return
      refresh()
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline)
      onCleanup(() => window.removeEventListener("online", onOnline))
    }
  }

  // Patch E: refetch on window focus (debounced ~500ms to avoid double-fetch
  // when both focus and visibilitychange fire on tab return).
  if (opts.refetchOnFocus !== false) {
    let focusTimer: ReturnType<typeof setTimeout> | null = null
    const onFocus = () => {
      if (focusTimer) return
      focusTimer = setTimeout(() => {
        focusTimer = null
        if (typeof document !== "undefined" && document.hidden) return
        refresh()
      }, 500)
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus)
      onCleanup(() => {
        window.removeEventListener("focus", onFocus)
        if (focusTimer) clearTimeout(focusTimer)
      })
    }
  }

  // --- Cleanup ---
  onCleanup(() => {
    stopPolling()
    controller?.abort()
    if (throttleTimer) clearTimeout(throttleTimer)
    unsubInvalidate()
    unregisterPrefetch(currentKey)
  })

  // --- Throttled cache write (prevent spam on rapid WS pushes, always persist latest value) ---
  function throttledCacheWrite(value: T) {
    if (!persist) return
    pendingCacheWrite = { key: currentKey, value }
    if (throttleTimer) return // already scheduled — timer will flush latest pendingCacheWrite
    throttleTimer = setTimeout(() => {
      if (pendingCacheWrite && pendingCacheWrite.key === currentKey) {
        writeCache(pendingCacheWrite.key, pendingCacheWrite.value)
      }
      pendingCacheWrite = null
      throttleTimer = null
    }, 500)
  }

  // --- Optimistic mutation ---
  function mutate(fn: (prev: T | null) => T) {
    const next = fn(data())
    setData(() => next)
    if (persist) writeCache(currentKey, next)
  }

  // --- Imperative lifecycle control ---
  function pause() {
    userPaused = true
    stopPolling()
    controller?.abort()
  }

  function resume() {
    userPaused = false
    refresh()
    if (opts.enabled?.() !== false) startPolling(effectivePollInterval())
  }

  // --- Prefetch registry ---
  registerPrefetch(currentKey, () => { refresh() })

  return {
    data,
    loading,
    refreshing,
    stale,
    error,
    refresh,
    mutate,
    pause,
    resume,
    prefetch: () => refresh(),
  }
}
