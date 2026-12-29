# Changelog

## 2.0.1 (2026-12-29)

### Fixed

- **SWR race-condition guards** — Tracks monotonic fetch sequence and active key so out-of-order responses after reactive key switches cannot overwrite newer data or leak into the new cache entry (`b46c511`).
- **Concurrent dedupe & `enabled` transitions** — Joins concurrent non-forced `refresh()` calls instead of self-aborting, clears stale inflight entries before forced/key-switch refreshes, auto-fetches when `enabled` flips `false -> true`, and persists the latest value inside `throttledCacheWrite`.
- **Poll floor & reactive intervals** — Keeps `pollFloorMs` active after WebSocket delivery so non-WS mutations still converge, supports reactive/non-positive `pollInterval`, and gates visibility resume on `enabled`.

### CI

- Switched `publish.yml` to npm OIDC Trusted Publishing on Node 24 (`actions/checkout@v6`, `actions/setup-node@v6`, no `NPM_TOKEN`), defaulting to the `next` dist-tag for Solid 2 (`e2e4827`).

## 2.0.0 (2026-12-20)

### Breaking

- **Solid 2 required** — peer dependencies are now `solid-js ^2.0.0` and `@solidjs/web ^2.0.0`. Solid 1 apps stay on `@uikode/tide@1.x`.

### Changed

- Migrated to Solid 2 APIs: `onSettled` (was `onMount`), two-argument `createEffect(compute, apply)`, context-as-component provider, `ownedWrite` signals written from effects, JSX runtime from `@solidjs/web`.
- Build toolchain: Vite library mode with `@solidjs/vite-plugin` (was tsup + esbuild-plugin-solid); declarations via `tsc`. Published dist layout unchanged (`dist/index.js`, `dist/skeleton/index.js`).

### Added

- Solid 2 runtime tests: `createTide` fetch-on-settled, `TideProvider` + `Skeleton` render (9 tests total).

## 1.2.0 (2026-06-23)

### Added

- **`pause()` / `resume()` API** — imperative control over Tide's polling and refresh lifecycle. Call `pause()` before optimistic mutations to prevent background polling from overwriting state, then `resume()` + `await refresh()` after the operation completes.

## 1.1.1 (2026-06-13)

### Fixed

- **Reactive key cache corruption** — `createTide` with reactive `key` (e.g. filter tabs) now correctly tracks the active key for cache read/write, dedup, and devLog. Previously, switching keys caused data to be cached under the original key, resulting in stale or missing data when switching back.

### Added

- **SkeletonDashboard** — includes chart + health summary section matching real layout
- **Docs** — "Reactive key — filter/tab switching" pattern with cache behavior explanation

### CI

- Add `workflow_dispatch` trigger for manual runs
- Add npm publish workflow on GitHub release

## 1.1.0 (2026-06-10)

### New Features

- **`url` shorthand** — pass a URL string instead of a fetcher function; built-in handler with `credentials: 'include'`, AuthError detection, and abort support
- **`transform`** — transform response body before caching (pairs with `url`)
- **`wsPath`** — dot-notation path to auto-extract data from WebSocket messages (e.g. `"data.stack"`)
- **`hashCompare`** — content-based deduplication via djb2 hash; skips reactive updates when data is identical
- **ETag / 304 support** — `etag: true` enables conditional fetch with `If-None-Match`; returns `NOT_MODIFIED` sentinel to skip unnecessary updates
- **Reactive `key` and `url`** — pass a getter `() => string` to re-fetch automatically when key/url changes (dynamic routes, search params)
- **`enabled` flag** — reactive condition to pause/resume fetch+poll+WS processing
- **WS exponential backoff** — reconnect delay scales from 1s to 30s (configurable via `reconnect` prop on TideProvider)
- **WS heartbeat ping** — sends ping frame every 25s to keep connection alive (configurable, disable with `heartbeat: false`)
- **`persist` default `true`** — sessionStorage persistence is now opt-in by default (was opt-in before)

### New Exports

- `createUrlFetcher(url, options)` — built-in URL fetcher with ETag, abort, credentials
- `NOT_MODIFIED` — sentinel symbol for 304 responses
- `contentHash(data)` / `djb2(str)` — content hashing utilities
- `readETag(key)` / `writeETag(key, etag)` / `clearETag(key)` — ETag storage helpers

### Improvements

- `TideOptions<T>` is now a discriminated union (`TideFetcherOptions | TideUrlOptions`) for better type safety
- `MaybeReactive<T>` type for reactive-or-static values
- `TideProviderProps` extended with `reconnect` and `heartbeat` config
- WebSocket provider rewritten with proper backoff + heartbeat lifecycle

### Internal

- Added vitest + jsdom test setup (7 unit tests)
- Added `hash.ts`, `etag.ts`, `fetcher.ts` modules

### Migration from 1.0.0

No breaking changes. All existing `createTide({ key, fetcher, ... })` calls continue to work unchanged.

New features are purely additive:
- To use URL shorthand: replace `fetcher` with `url` (and optionally `transform`)
- To enable ETag: add `etag: true` to URL-based options
- To use wsPath: replace `ws: (msg) => msg?.data?.stack ?? null` with `wsPath: "data.stack"`
- `persist` is now `true` by default — if you relied on the old default (`false`), explicitly set `persist: false`

---

## 1.0.0 (2026-06-08)

### Features

- `createTide<T>()` — 5-layer data flow: cache → WS → HTTP → retry → optimistic
- `TideProvider` — shared WebSocket context with auto-reconnect
- `useTideWS()` — raw WebSocket data signal
- `useTideWSConnected()` — reactive connection status
- `prefetch()` — warm cache on hover for instant navigation
- `mutate()` — optimistic UI updates
- sessionStorage persistence — 0ms render on page revisit
- Visibility pause — stop polling when tab hidden
- Refetch on focus — refresh after 30s+ tab away
- Refetch on reconnect — refresh when network restored
- Request deduplication — same key = one inflight request
- Abort on re-fetch — no race conditions
- Exponential backoff retry (1s, 2s, 4s)
- `AuthError` detection (401/403 → stop polling)
- Dev logging — cache hit/miss/timing in console

### Skeleton Components

- `Skeleton` — base shimmer
- `SkeletonCard` — card with configurable lines
- `SkeletonTable` — table rows shimmer
- `SkeletonGrid` — grid layout shimmer
- `SkeletonDashboard` — full dashboard placeholder
- `SkeletonStack` — stack list shimmer
- `SkeletonScheduler` — scheduler layout shimmer

### Package

- Zero dependencies (solid-js peer only)
- ESM only, tree-shakeable
- Full TypeScript declarations
- ~8.5KB bundle (2.8KB gzip)
- MIT license
