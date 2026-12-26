// The board has no login and can read and edit every project, so it answers this
// machine only unless DEV_CENTER_HOST names another address to serve on.

const loopbackNames = ["localhost", "127.0.0.1", "::1"];
const everyAddress = ["0.0.0.0", "::"];

export function listenHost(configured?: string): string {
  return configured?.trim() || "127.0.0.1";
}

/** True when the Host header names this machine or the configured address. */
export function isAllowedHost(header: string | undefined, configured?: string): boolean {
  // An IPv6 address is in brackets here, but not in DEV_CENTER_HOST.
  const name = (header ?? "").toLowerCase().replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
  const extra = configured?.trim().toLowerCase();
  if (extra && everyAddress.includes(extra)) {
    return true; // serving every address on purpose, under names we can't list
  }
  return loopbackNames.includes(name) || (Boolean(extra) && name === extra);
}

/** The same rule for Vite, which checks the Host header again on its own. */
export function viteAllowedHosts(configured?: string): true | string[] {
  const extra = configured?.trim().toLowerCase();
  if (!extra) {
    return [];
  }
  return everyAddress.includes(extra) ? true : [extra];
}
