import { describe, it, expect, beforeEach, vi } from "vitest"
import { readCache, writeCache, invalidateCache, cacheAge, onCacheInvalidate } from "./cache"

describe("cache round-trip", () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.useRealTimers()
  })

  it("readCache/writeCache round-trips structured data", () => {
    writeCache("user", { name: "alice", roles: ["admin"] })
    expect(readCache("user")).toEqual({ name: "alice", roles: ["admin"] })
  })

  it("returns null for missing key", () => {
    expect(readCache("nope")).toBeNull()
  })

  it("invalidateCache removes entry", () => {
    writeCache("tmp", 1)
    invalidateCache("tmp")
    expect(readCache("tmp")).toBeNull()
  })

  it("onCacheInvalidate notifies subscribers on invalidateCache and unsubscribes cleanly", () => {
    const spy = vi.fn()
    const unsub = onCacheInvalidate("tmp-key", spy)
    invalidateCache("other-key")
    expect(spy).not.toHaveBeenCalled()

    invalidateCache("tmp-key")
    expect(spy).toHaveBeenCalledTimes(1)

    unsub()
    invalidateCache("tmp-key")
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe("cache expiry & version", () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  it("expires when maxAge exceeded", () => {
    writeCache("k", "v")
    vi.setSystemTime(31_000) // 31s later, staleTime/cacheTime of 30s
    expect(readCache("k", 30_000)).toBeNull()
  })

  it("returns value within maxAge", () => {
    writeCache("k", "v")
    vi.setSystemTime(10_000)
    expect(readCache("k", 30_000)).toBe("v")
  })

  it("no maxAge means no expiry", () => {
    writeCache("k", "v")
    vi.setSystemTime(1_000_000)
    expect(readCache("k")).toBe("v")
  })

  it("cacheAge returns ms since write", () => {
    writeCache("k", "v")
    vi.setSystemTime(5_000)
    expect(cacheAge("k")).toBe(5_000)
  })

  it("cacheAge returns Infinity for missing key", () => {
    expect(cacheAge("missing")).toBe(Infinity)
  })
})