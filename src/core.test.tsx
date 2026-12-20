import { describe, it, expect, vi } from "vitest"
import { render } from "@solidjs/web"
import { createTide } from "./core"
import { TideProvider } from "./ws"
import { Skeleton } from "./skeleton/Skeleton"

describe("Solid 2 runtime", () => {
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
})
