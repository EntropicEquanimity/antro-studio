import { readFileSync } from "node:fs";

interface Cookie {
  domain: string;
  name: string;
  value: string;
  path: string;
}

/**
 * A small cookie jar: enough for platforms that set a few session cookies on the first page
 * and expect them back. Cookies can be preloaded from a Netscape cookies.txt that the person
 * exports from a browser (only ever a throwaway account, never a brand account).
 */
export class CookieJar {
  private cookies: Cookie[] = [];

  static fromNetscapeFile(file: string): CookieJar {
    return CookieJar.fromNetscape(readFileSync(file, "utf8"));
  }

  /** Parses the cookies.txt format browser extensions export: domain, flag, path, secure, expiry, name, value. */
  static fromNetscape(text: string): CookieJar {
    const jar = new CookieJar();
    for (let line of text.split(/\r?\n/)) {
      if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
      if (!line.trim() || line.startsWith("#")) continue;
      const f = line.split("\t");
      if (f.length < 7) continue;
      jar.set(f[0], f[5], f[6], f[2] || "/");
    }
    return jar;
  }

  set(domain: string, name: string, value: string, path = "/"): void {
    const d = domain.replace(/^\./, "").toLowerCase();
    this.cookies = this.cookies.filter((c) => !(c.domain === d && c.name === name && c.path === path));
    this.cookies.push({ domain: d, name, value, path });
  }

  get(host: string, name: string): string | undefined {
    return this.matching(host, "/").find((c) => c.name === name)?.value;
  }

  /** The Cookie header for a request URL. */
  header(url: string): string | undefined {
    const u = new URL(url);
    const list = this.matching(u.hostname, u.pathname);
    return list.length ? list.map((c) => `${c.name}=${c.value}`).join("; ") : undefined;
  }

  /** Stores the Set-Cookie headers of a response. Deleted cookies (empty or expired) are removed. */
  store(url: string, setCookies: string[]): void {
    const host = new URL(url).hostname;
    for (const sc of setCookies) {
      const [pair, ...attrs] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let domain = host;
      let path = "/";
      let expired = false;
      for (const a of attrs) {
        const [k, v = ""] = a.split("=").map((s) => s.trim());
        const key = k.toLowerCase();
        if (key === "domain" && v) domain = v;
        else if (key === "path" && v) path = v;
        else if (key === "max-age" && Number(v) <= 0) expired = true;
        else if (key === "expires" && Date.parse(v) < Date.now()) expired = true;
      }
      const d = domain.replace(/^\./, "").toLowerCase();
      this.cookies = this.cookies.filter((c) => !(c.domain === d && c.name === name && c.path === path));
      if (!expired && value !== "") this.cookies.push({ domain: d, name, value, path });
    }
  }

  private matching(host: string, path: string): Cookie[] {
    const h = host.toLowerCase();
    return this.cookies.filter((c) => (h === c.domain || h.endsWith("." + c.domain)) && path.startsWith(c.path));
  }
}
