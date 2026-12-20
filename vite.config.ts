import { resolve } from "node:path"
import { defineConfig } from "vite"
import solid from "@solidjs/vite-plugin"

// Library build: JSX compiles to the Solid 2 runtime (@solidjs/web),
// preserving the published dist layout (dist/index.js, dist/skeleton/index.js).
export default defineConfig({
  plugins: [solid()],
  build: {
    lib: {
      entry: {
        index: resolve(import.meta.dirname, "src/index.ts"),
        "skeleton/index": resolve(import.meta.dirname, "src/skeleton/index.ts"),
      },
      formats: ["es"],
    },
    rollupOptions: {
      external: ["solid-js", "@solidjs/web"],
    },
    sourcemap: false,
    minify: true,
    emptyOutDir: true,
  },
})
