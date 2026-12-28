import { describe, it, expect, vi, afterEach } from "vitest"
import { deduped, fetchWithRetry, AuthError } from "./retry"

describe("deduped", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("returns the same promise for the same key while in-flight", () => {
    let resolveFn: (v: string) => void = () => {}
    const fn = vi.fn(() => new Promise<string>(r => { resolveFn = r }))
    const p1 = deduped("k", fn)
    const p2 = deduped("k", fn)
    expect(p1).toBe(p2)
    expect(fn).toHaveBeenCalledTimes(1)
    resolveFn("done")
  })

  it("runs fn again after the first settles", async () => {
    const fn = vi.fn(async () => 42)
    await deduped("k2", fn)
    await deduped("k2", fn)
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it("dedupes across concurrent callers, runs once", async () => {
    const fn = vi.fn(async () => "x")
    const [a, b] = await Promise.all([deduped("k3", fn), deduped("k3", fn)])
    expect(a).toBe("x")
    expect(b).toBe("x")
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

describe("fetchWithRetry", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it("returns result on first success", async () => {
    const fn = vi.fn(async () => "ok")
    await expect(fetchWithRetry(fn, 3)).resolves.toBe("ok")
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it("retries on transient failure with backoff, then succeeds", async () => {
    vi.useFakeTimers()
    const fn = vi.fn<(opts?: { signal?: AbortSignal }) => Promise<string>>()
    fn.mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce("recovered")
    const p = fetchWithRetry(fn, 3)
    // advance backoff: first retry waits 2^0 * 1000 = 1000ms
    await vi.advanceTimersByTimeAsync(1100)
    await expect(p).resolves.toBe("recovered")
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it("throws after exhausting retries", async () => {
    vi.useFakeTimers()
    const fn = vi.fn(async () => { throw new Error("boom") })
    const p = fetchWithRetry(fn, 2)
    // Attach rejection handler BEFORE advancing timers to avoid unhandled rejection.
    const assertion = expect(p).rejects.toThrow("boom")
    await vi.advanceTimersByTimeAsync(1000 + 2000) // backoff 1s then 2s
    await assertion
    expect(fn).toHaveBeenCalledTimes(3) // initial + 2 retries
  })

  it("does NOT retry AuthError", async () => {
    const fn = vi.fn(async () => { throw new AuthError("401") })
    await expect(fetchWithRetry(fn, 3)).rejects.toThrow("401")
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it("re-throws AbortError immediately", async () => {
    const abortErr = new DOMException("aborted", "AbortError")
    const fn = vi.fn(async () => { throw abortErr })
    await expect(fetchWithRetry(fn, 3)).rejects.toThrow(abortErr)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it("re-throws when signal already aborted", async () => {
    const ac = new AbortController()
    ac.abort()
    const fn = vi.fn(async () => { throw new DOMException("aborted", "AbortError") })
    await expect(fetchWithRetry(fn, 3, ac.signal)).rejects.toThrow()
    expect(fn).toHaveBeenCalledTimes(1)
  })
})