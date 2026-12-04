import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { CookieJar } from "./cookies.js";
import { DownloadError } from "./types.js";

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpOptions {
  fetch?: FetchFn;
  cookies?: CookieJar;
  /** Minimum gap between requests, to stay polite (default 3000 ms). */
  delayMs?: number;
  /** Retries on 5xx and network errors (429 is reported, never hammered). */
  retries?: number;
  userAgent?: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Debug lines (studio fetch --debug): each request's status, redirects, size and cookie names. */
  trace?: (line: string) => void;
}

export interface HttpResponse {
  status: number;
  /** Final URL after redirects (a login redirect shows up here). */
  url: string;
  headers: Headers;
  text: string;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** Form fields, sent as application/x-www-form-urlencoded. */
  form?: Record<string, string>;
  query?: Record<string, string>;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Shared by every extractor: cookies, one request at a time with a gap, retries, file downloads. */
export class Http {
  readonly cookies: CookieJar;
  trace?: (line: string) => void;
  private readonly fetchFn: FetchFn;
  private readonly delayMs: number;
  private readonly retries: number;
  private readonly userAgent: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private last = Number.NEGATIVE_INFINITY;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(o: HttpOptions = {}) {
    this.fetchFn = o.fetch ?? ((u, i) => fetch(u, i));
    this.cookies = o.cookies ?? new CookieJar();
    this.delayMs = o.delayMs ?? 3000;
    this.retries = o.retries ?? 2;
    this.userAgent = o.userAgent ?? DEFAULT_UA;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? Date.now;
    this.trace = o.trace;
  }

  async request(url: string, o: RequestOptions = {}): Promise<HttpResponse> {
    const res = await this.send(url, o);
    const out = { status: res.status, url: res.url || url, headers: res.headers, text: await res.text() };
    if (this.trace) {
      const u = new URL(url);
      const final = out.url !== url && !out.url.startsWith(url) ? ` -> ${new URL(out.url).pathname}` : "";
      const cookies = (res.headers.getSetCookie?.() ?? []).map((c) => c.split("=")[0]).join(",");
      this.trace(`${o.method ?? (o.form ? "POST" : "GET")} ${u.host}${u.pathname} ${out.status}${final} ${out.text.length}B ${res.headers.get("content-type") ?? ""}${cookies ? ` set:${cookies}` : ""}`);
    }
    return out;
  }

  async json(url: string, o: RequestOptions = {}): Promise<{ res: HttpResponse; data: any }> {
    const res = await this.request(url, o);
    try {
      return { res, data: JSON.parse(res.text) };
    } catch {
      return { res, data: undefined };
    }
  }

  /** Streams a media URL into a file. */
  async download(url: string, file: string, headers: Record<string, string> = {}): Promise<number> {
    const res = await this.send(url, { headers });
    if (!res.ok || !res.body) throw new DownloadError("changed", `media download failed: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream), createWriteStream(file));
    return Number(res.headers.get("content-length") ?? 0);
  }

  /** Requests run one at a time, at least delayMs apart. */
  private send(url: string, o: RequestOptions): Promise<Response> {
    const run = this.queue.then(() => this.sendNow(url, o));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async sendNow(url: string, o: RequestOptions): Promise<Response> {
    const full = new URL(url);
    for (const [k, v] of Object.entries(o.query ?? {})) full.searchParams.set(k, v);
    const headers: Record<string, string> = { "User-Agent": this.userAgent, "Accept-Language": "en-US,en;q=0.9", ...o.headers };
    let body: string | undefined;
    if (o.form) {
      body = new URLSearchParams(o.form).toString();
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
    for (let attempt = 0; ; attempt++) {
      const wait = this.last + this.delayMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.last = this.now();
      const cookie = this.cookies.header(full.toString());
      try {
        const res = await this.fetchFn(full.toString(), {
          method: o.method ?? (o.form ? "POST" : "GET"),
          headers: cookie ? { ...headers, Cookie: cookie } : headers,
          body,
          redirect: "follow",
        });
        this.cookies.store(res.url || full.toString(), res.headers.getSetCookie?.() ?? []);
        if (res.status === 429) throw new DownloadError("rate-limited", `${full.hostname} says too many requests (HTTP 429); try again later`);
        if (res.status >= 500 && attempt < this.retries) {
          await this.sleep(this.delayMs * 2 ** (attempt + 1));
          continue;
        }
        return res;
      } catch (e) {
        if (e instanceof DownloadError) throw e;
        if (attempt >= this.retries) {
          const cause = (e as any)?.cause?.code ?? (e as any)?.cause?.message ?? (e as Error).message;
          throw new DownloadError("network", `could not reach ${full.hostname} (${cause})`);
        }
        await this.sleep(this.delayMs * 2 ** (attempt + 1));
      }
    }
  }
}
