import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, cleanup } from "@solidjs/testing-library"
import { createTide } from "./core"
import { TideProvider, useTideWSConnected } from "./ws"
import type { TideResult } from "./types"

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

/** Minimal fake WebSocket for TideProvider. */
class MockWS {
  static instances: MockWS[] = []
  static OPEN = 1
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: any) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  sent: string[] = []
  constructor(url: string) { MockWS.instances.push(this) }
  send(d: string) { this.sent.push(d) }
  close() { this.readyState = 3 }
}

describe("TideProvider — reconnect backoff", () => {
  let origWS: any

  beforeEach(() => {
    sessionStorage.clear()
    vi.useFakeTimers()
    MockWS.instances = []
    origWS = (globalThis as any).WebSocket
    ;(globalThis as any).WebSocket = MockWS
  })

  afterEach(() => {
    cleanup()
    ;(globalThis as any).WebSocket = origWS
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("reconnect backoff resets to baseMs after successful connect", async () => {
    const wrapper = (props: any) => (
      <TideProvider ws={{ url: "ws://test" }} reconnect={{ baseMs: 1000, maxMs: 5000 }}>
        {props.children}
      </TideProvider>
    )
    renderHook(() => {}, { wrapper })

    const sock = MockWS.instances[0]
    expect(sock).toBeTruthy()

    // Open first connection — backoff resets (no visible effect yet)
    sock.onopen?.()
    expect(sock.readyState).not.toBe(MockWS.OPEN) // open sets via setConnected only

    // Close it → schedules reconnect at baseMs (1000)
    sock.onclose?.()
    expect(MockWS.instances.length).toBe(1) // no reconnect yet, timer pending

    await vi.advanceTimersByTimeAsync(1001)
    expect(MockWS.instances.length).toBe(2) // reconnect fired at baseMs

    // Successfully connect again → backoff resets. Close again → reconnect at baseMs (not doubled).
    const sock2 = MockWS.instances[1]
    sock2.onopen?.()
    sock2.onclose?.()
    await vi.advanceTimersByTimeAsync(1001)
    expect(MockWS.instances.length).toBe(3) // still baseMs, not 2000ms
  })

  it("connected accessor toggles on open/close", async () => {
    const wrapper = (props: any) => (
      <TideProvider ws={{ url: "ws://test" }} reconnect={{ baseMs: 10_000, maxMs: 50_000 }}>
        {props.children}
      </TideProvider>
    )
    const { result } = renderHook(() => useTideWSConnected(), { wrapper })

    expect(result()).toBe(false)
    const sock = MockWS.instances[0]
    sock.onopen?.()
    expect(result()).toBe(true)
    sock.onclose?.()
    expect(result()).toBe(false)
  })
})

describe("createTide + WS — polling resumes until WS delivers after reconnect (Patch A)", () => {
  let origWS: any

  beforeEach(() => {
    sessionStorage.clear()
    vi.useRealTimers()
    MockWS.instances = []
    origWS = (globalThis as any).WebSocket
    ;(globalThis as any).WebSocket = MockWS
  })

  afterEach(() => {
    cleanup()
    ;(globalThis as any).WebSocket = origWS
    vi.restoreAllMocks()
  })

  it("stops polling after WS delivers, resumes after WS drop, stops again on next push", async () => {
    const fetcher = vi.fn(async () => ({ n: 0 }))
    const wrapper = (props: any) => (
      <TideProvider ws={{ url: "ws://test" }} reconnect={{ baseMs: 40, maxMs: 100 }}>
        {props.children}
      </TideProvider>
    )
    let tide!: TideResult<{ n: number }>
    renderHook(() => {
      tide = createTide<{ n: number }>({
        key: "ws-k",
        fetcher,
        pollInterval: 50,
        staleTime: 30, // small so polling actually re-fetches once stale
        ws: (msg: any) => (msg?.type === "update" ? msg.data : null),
      })
      return tide
    }, { wrapper })

    // Initial mount fetch
    await waitFor(() => fetcher.mock.calls.length >= 1)
    const callsAfterMount = fetcher.mock.calls.length

    const sock = MockWS.instances[0]
    sock.onopen?.()
    sock.onmessage?.({ data: JSON.stringify({ type: "update", data: { n: 1 } }) })
    await waitFor(() => tide.data()?.n === 1)

    // With WS delivered, polling stops → fetcher count stable over time
    await sleep(120)
    const callsAfterDelivered = fetcher.mock.calls.length
    expect(callsAfterDelivered).toBeLessThan(callsAfterMount + 4) // no runaway polling

    // WS drops → polling resumes → fetcher called again
    sock.onclose?.()
    await sleep(300)
    expect(fetcher.mock.calls.length).toBeGreaterThan(callsAfterDelivered)

    // Reconnect + fresh push → polling stops again
    await waitFor(() => MockWS.instances.length >= 2)
    const sock2 = MockWS.instances[1]
    sock2.onopen?.()
    sock2.onmessage?.({ data: JSON.stringify({ type: "update", data: { n: 2 } }) })
    await waitFor(() => tide.data()?.n === 2)
    const callsAfterReconnectPush = fetcher.mock.calls.length
    await sleep(120)
    expect(fetcher.mock.calls.length).toBeLessThan(callsAfterReconnectPush + 4)
  })
})