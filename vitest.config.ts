import { defineConfig } from "vitest/config"
import solid from "@solidjs/vite-plugin"

export default defineConfig({
  plugins: [solid()],
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.test.{ts,tsx}"],
  },
})
