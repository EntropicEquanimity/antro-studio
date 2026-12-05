import type { Antro, AntroAccount, AntroBrand, AntroContent, AntroPost, ContentInput, MediaRef, PostEvent, PostInput, SubmitResult } from "./types.js";
import { AntroError } from "./types.js";

/**
 * antro's HTTP API on the same PC (antro §11). An agent token from antro's Agents page goes in
 * `Authorization: Bearer`; agent tokens can draft and submit but never confirm, approve or veto.
 */
const pick = (o: any, ...keys: string[]) => keys.map((k) => o?.[k]).find((v) => v !== undefined);

export class HttpAntro implements Antro {
  private readonly base: string;
  private readonly f: typeof fetch;

  /** The token may be a function so a token saved while the studio runs takes effect without a restart. */
  private readonly tokenOf: () => string | undefined;

  constructor(o: { url: string; token?: string | (() => string | undefined); fetch?: typeof fetch }) {
    this.tokenOf = typeof o.token === "function" ? o.token : () => o.token as string | undefined;
    this.base = `${o.url.replace(/\/$/, "")}/api/v1`;
    this.f = o.fetch ?? fetch;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = this.tokenOf();
    if (!token) throw new AntroError("no_token", "no antro token: create one on antro's Agents page, then run `studio antro token <token>`");
    let res: Response;
    try {
      res = await this.f(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e: any) {
      throw new AntroError("unreachable", `can't reach antro at ${this.base.replace(/\/api\/v1$/, "")}; is it running? (${e.cause?.code ?? e.message})`);
    }
    const text = await res.text();
    let data: any;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    if (!res.ok) {
      const err = data?.error ?? {};
      const hint = res.status === 401 ? " (check the antro token)" : err.code === "person_required" ? " (only the person can do this in antro)" : "";
      throw new AntroError(err.code ?? `http_${res.status}`, `antro: ${err.message ?? res.statusText}${hint}`, res.status);
    }
    return data as T;
  }

  /** Lists may come bare or wrapped as {items: [...]}. */
  private list<T>(d: any, key: string): T[] {
    return Array.isArray(d) ? d : (d?.[key] ?? d?.items ?? []);
  }

  health() { return this.call<{ version?: string }>("GET", "/health"); }
  async brands() {
    return this.list<any>(await this.call("GET", "/brands"), "brands").map((b): AntroBrand => ({ id: String(pick(b, "id", "ID")), name: String(pick(b, "name", "Name") ?? "") }));
  }
  async accounts() {
    // antro M2 sends accounts with Go-style keys (ID, BrandID, ...); accept both spellings.
    return this.list<any>(await this.call("GET", "/accounts"), "accounts").map((a): AntroAccount => ({
      id: String(pick(a, "id", "ID")),
      brand_id: String(pick(a, "brand_id", "BrandID") ?? ""),
      platform: String(pick(a, "platform", "Platform") ?? ""),
      handle: String(pick(a, "handle", "Handle") ?? ""),
      display_name: pick(a, "display_name", "DisplayName"),
      mode: (pick(a, "mode", "Mode") ?? (["x", "tiktok"].includes(String(pick(a, "platform", "Platform"))) ? "manual" : "auto")) as AntroAccount["mode"],
      status: String(pick(a, "status", "Status") ?? ""),
    }));
  }
  createContent(c: ContentInput) { return this.call<AntroContent>("POST", "/content", c); }
  getContent(id: string) { return this.call<AntroContent>("GET", `/content/${encodeURIComponent(id)}`); }
  async findBySourceRef(ref: string) {
    const items = this.list<AntroContent>(await this.call("GET", `/content?source_ref=${encodeURIComponent(ref)}`), "content");
    return items.filter((c) => !c.source_ref || c.source_ref === ref);
  }
  updateContent(id: string, patch: Partial<Pick<ContentInput, "title" | "description" | "tags">>) {
    return this.call<AntroContent>("PATCH", `/content/${encodeURIComponent(id)}`, patch);
  }
  async addMedia(id: string, media: MediaRef[]) {
    // antro M2 takes one {path, role} per call.
    let item: AntroContent | undefined;
    for (const m of media) item = await this.call<AntroContent>("POST", `/content/${encodeURIComponent(id)}/media`, m);
    return item ?? this.getContent(id);
  }
  addPosts(id: string, posts: PostInput[]) { return this.call<AntroContent>("POST", `/content/${encodeURIComponent(id)}/posts`, { posts }); }
  updatePost(id: string, patch: Partial<Omit<PostInput, "account_id">>) { return this.call<AntroPost>("PATCH", `/posts/${encodeURIComponent(id)}`, patch); }
  async validatePost(id: string) {
    const r = await this.call<any>("POST", `/posts/${encodeURIComponent(id)}/validate`);
    return { problems: (r?.problems ?? []).map((p: any) => (typeof p === "string" ? p : p.message ?? JSON.stringify(p))) };
  }
  submit(postId: string) { return this.call<SubmitResult>("POST", `/posts/${encodeURIComponent(postId)}/submit`); }
  withdraw(postId: string) { return this.call<SubmitResult>("POST", `/posts/${encodeURIComponent(postId)}/withdraw`); }
  async events(postId: string) { return this.list<PostEvent>(await this.call("GET", `/posts/${encodeURIComponent(postId)}/events`), "events"); }
}
