// The board has no login and can read and edit every project, so it answers this
// machine only unless DEV_CENTER_HOST names another address to serve on.

const loopbackNames = ["localhost", "127.0.0.1", "[::1]"];

export function listenHost(configured?: string): string {
  return configured?.trim() || "127.0.0.1";
}

/** True when the Host header names this machine or the configured address. */
export function isAllowedHost(header: string | undefined, configured?: string): boolean {
  const name = (header ?? "").toLowerCase().replace(/:\d+$/, "");
  const extra = configured?.trim().toLowerCase();
  if (extra === "0.0.0.0" || extra === "::") {
    return true; // serving every address on purpose, under names we can't list
  }
  return loopbackNames.includes(name) || (Boolean(extra) && name === extra);
}
