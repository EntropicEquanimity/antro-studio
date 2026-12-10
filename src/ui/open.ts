import { spawn } from "node:child_process";

/** Open a URL in the person's default browser. Never throws: the address is printed anyway. */
export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]];
  try {
    const c = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true });
    c.on("error", () => undefined);
    c.unref();
  } catch {
    /* the address is printed */
  }
}
