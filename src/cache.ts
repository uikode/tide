const CACHE_VERSION = 1
const PREFIX = "tide:"

interface CacheEntry<T> {
  data: T
  ts: number
  v: number
}

/** Read cached data. Returns null if missing, expired, or wrong version. */
export function readCache<T>(key: string, maxAge?: number): T | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + key)
    if (!raw) return null
    const entry = JSON.parse(raw) as CacheEntry<T>
    if (entry.v !== CACHE_VERSION) return null
    if (maxAge && Date.now() - entry.ts > maxAge) return null
    return entry.data
  } catch {
    return null
  }
}

/** Write data to cache. Evicts oldest on quota error or max entries. */
export function writeCache<T>(key: string, data: T): void {
  // Proactive LRU: prevent unlimited bloat
  const MAX_ENTRIES = 200
  let currentKeys = 0
  for (let i = 0; i < sessionStorage.length; i++) {
    if (sessionStorage.key(i)?.startsWith(PREFIX)) currentKeys++
  }
  if (currentKeys >= MAX_ENTRIES) evictOldest()

  const payload = JSON.stringify({ data, ts: Date.now(), v: CACHE_VERSION })
  try {
    sessionStorage.setItem(PREFIX + key, payload)
  } catch {
    evictOldest()
    try {
      sessionStorage.setItem(PREFIX + key, payload)
    } catch {
      // truly full — silent fail
    }
  }
}

const invalidationListeners = new Map<string, Set<() => void>>()

/** Subscribe to cache invalidations for a specific key. Returns unsubscribe function. */
export function onCacheInvalidate(key: string, cb: () => void): () => void {
  let listeners = invalidationListeners.get(key)
  if (!listeners) {
    listeners = new Set()
    invalidationListeners.set(key, listeners)
  }
  listeners.add(cb)
  return () => {
    listeners?.delete(cb)
    if (listeners?.size === 0) invalidationListeners.delete(key)
  }
}

/** Remove a specific cache entry and notify active Tide instances to clear lastFetchAt. */
export function invalidateCache(key: string): void {
  sessionStorage.removeItem(PREFIX + key)
  const listeners = invalidationListeners.get(key)
  if (listeners) {
    for (const cb of listeners) {
      try {
        cb()
      } catch {
        /* ignore listener errors */
      }
    }
  }
}

/** Get cache age in ms. Returns Infinity if not cached. */
export function cacheAge(key: string): number {
  try {
    const raw = sessionStorage.getItem(PREFIX + key)
    if (!raw) return Infinity
    const entry = JSON.parse(raw) as CacheEntry<unknown>
    return Date.now() - entry.ts
  } catch {
    return Infinity
  }
}

/** Evict the oldest tide cache entry to free space. */
function evictOldest(): void {
  let oldest = { key: "", ts: Infinity }
  for (let i = 0; i < sessionStorage.length; i++) {
    const k = sessionStorage.key(i)
    if (!k?.startsWith(PREFIX)) continue
    try {
      const { ts } = JSON.parse(sessionStorage.getItem(k)!) as { ts: number }
      if (ts < oldest.ts) oldest = { key: k, ts }
    } catch {
      continue
    }
  }
  if (oldest.key) sessionStorage.removeItem(oldest.key)
}
