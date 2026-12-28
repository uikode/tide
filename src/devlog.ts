/** Dev-mode logging for tide cache/fetch events. Silent in production. */
export function devLog(key: string, event: string, detail?: any): void {
  const isDev = typeof import.meta !== "undefined" && (import.meta as any).env?.DEV === true
  if (isDev) {
    console.log(
      `%c[tide:${key}]%c ${event}`,
      "color:#818cf8;font-weight:bold",
      "color:inherit",
      detail ?? ""
    )
  }
}
