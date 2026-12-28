import { describe, it, expect, vi, beforeEach } from "vitest"
import { createSignal } from "solid-js"
import { render } from "@solidjs/web"
import { createTide } from "./core"
import { TideProvider } from "./ws"
import { Skeleton } from "./skeleton/Skeleton"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("Solid 2 runtime", () => {
  beforeEach(() => sessionStorage.clear())

  it("createTide fetches on settled and exposes reactive data", async () => {
    const fetcher = vi.fn(async () => ({ ok: true }))
    let tide!: ReturnType<typeof createTide<{ ok: boolean }>>
    const dispose = render(() => {
      tide = createTide({ key: "solid2-test", fetcher, persist: false, pollInterval: 60_000 })
      return <div>{tide.loading() ? "loading" : "ready"}</div>
    }, document.createElement("div"))

    await vi.waitFor(() => expect(tide.data()).toEqual({ ok: true }))
    expect(fetcher).toHaveBeenCalled()
    expect(tide.loading()).toBe(false)
    dispose()
  })

  it("TideProvider and Skeleton render children", () => {
    const root = document.createElement("div")
    const dispose = render(
      () => (
        <TideProvider>
          <Skeleton class="x">child</Skeleton>
        </TideProvider>
      ),
      root,
    )
    expect(root.textContent).toContain("child")
    dispose()
  })

  it("discards stale out-of-order response when reactive key switches mid-flight", async () => {
    const [key, setKey] = createSignal("s2-card-A")
    let resolveA!: (v: { id: string; score: number }) => void
    const fetcher = vi.fn(async () => {
      if (key() === "s2-card-A") {
        return new Promise<{ id: string; score: number }>((res) => { resolveA = res })
      }
      return { id: "s2-card-B", score: 98 }
    })

    let tide!: ReturnType<typeof createTide<{ id: string; score: number }>>
    const dispose = render(() => {
      tide = createTide({ key, fetcher, persist: false, staleTime: 0, pollInterval: 0 })
      return <div />
    }, document.createElement("div"))

    await vi.waitFor(() => expect(typeof resolveA).toBe("function"))
    setKey("s2-card-B")
    await vi.waitFor(() => expect(tide.data()).toEqual({ id: "s2-card-B", score: 98 }))

    resolveA({ id: "s2-card-A", score: 90 })
    await sleep(30)
    expect(tide.data()).toEqual({ id: "s2-card-B", score: 98 })
    dispose()
  })

  it("auto-fetches immediately when enabled transitions from false to true", async () => {
    const [enabled, setEnabled] = createSignal(false)
    const fetcher = vi.fn(async () => ({ ok: true }))
    let tide!: ReturnType<typeof createTide<{ ok: boolean }>>
    const dispose = render(() => {
      tide = createTide({
        key: "s2-enable-flip",
        fetcher,
        enabled,
        persist: false,
        staleTime: 0,
        pollInterval: 0,
      })
      return <div />
    }, document.createElement("div"))

    await sleep(40)
    expect(fetcher).toHaveBeenCalledTimes(0)

    setEnabled(true)
    await vi.waitFor(() => expect(tide.data()).toEqual({ ok: true }))
    expect(fetcher).toHaveBeenCalledTimes(1)
    dispose()
  })

  it("joins concurrent non-forced refresh() calls without self-aborting", async () => {
    const fetcher = vi.fn(async (opts?: { signal?: AbortSignal }) => {
      await sleep(25)
      if (opts?.signal?.aborted) {
        const err = new Error("Aborted")
        err.name = "AbortError"
        throw err
      }
      return { value: 42 }
    })
    let tide!: ReturnType<typeof createTide<{ value: number }>>
    const dispose = render(() => {
      tide = createTide({
        key: "s2-concurrent-join",
        fetcher,
        persist: false,
        staleTime: 0,
        pollInterval: 0,
      })
      return <div />
    }, document.createElement("div"))

    await Promise.all([tide.refresh(), tide.refresh()])
    await vi.waitFor(() => expect(tide.data()).toEqual({ value: 42 }))
    expect(fetcher).toHaveBeenCalledTimes(1)
    dispose()
  })
})
