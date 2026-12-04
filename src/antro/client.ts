import type { Antro, AntroAccount, AntroBrand, AntroContent, AntroPost, ContentInput, MediaRef, PostEvent, PostInput, SubmitResult } from "./types.js";
import { AntroError } from "./types.js";

/**
 * antro's HTTP API on the same PC (antro §11). An agent token from antro's Agents page goes in
 * `Authorization: Bearer`; agent tokens can draft and submit but never confirm, approve or veto.
 */
export class HttpAntro implements Antro {
  private readonly base: string;
  private readonly f: typeof fetch;

  constructor(o: { url: string; token?: string; fetch?: typeof fetch }, private readonly token = o.token) {
    this.base = `${o.url.replace(/\/$/, "")}/api/v1`;
    this.f = o.fetch ?? fetch;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.token) throw new AntroError("no_token", "no antro token: create one on antro's Agents page, then run `studio antro token <token>`");
    let res: Response;
    try {
      res = await this.f(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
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
  async brands() { return this.list<AntroBrand>(await this.call("GET", "/brands"), "brands"); }
  async accounts() { return this.list<AntroAccount>(await this.call("GET", "/accounts"), "accounts"); }
  createContent(c: ContentInput) { return this.call<AntroContent>("POST", "/content", c); }
  getContent(id: string) { return this.call<AntroContent>("GET", `/content/${encodeURIComponent(id)}`); }
  async findBySourceRef(ref: string) {
    const items = this.list<AntroContent>(await this.call("GET", `/content?source_ref=${encodeURIComponent(ref)}`), "content");
    return items.filter((c) => !c.source_ref || c.source_ref === ref);
  }
  updateContent(id: string, patch: Partial<Pick<ContentInput, "title" | "description" | "tags">>) {
    return this.call<AntroContent>("PATCH", `/content/${encodeURIComponent(id)}`, patch);
  }
  addMedia(id: string, media: MediaRef[]) { return this.call<AntroContent>("POST", `/content/${encodeURIComponent(id)}/media`, { media }); }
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
