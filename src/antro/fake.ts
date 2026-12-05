import type { Antro, AntroAccount, AntroBrand, AntroContent, AntroPost, ContentInput, MediaRef, PostEvent, PostInput, PostState, SubmitResult } from "./types.js";
import { AntroError, EDITABLE_STATES } from "./types.js";

/**
 * An in-memory antro that follows antro's rules (§5.3): agents draft and submit; "ask" brands
 * wait for approval, "auto" brands get a veto window; only person helpers approve, veto, edit
 * or publish. Used by tests and `--dry-run` style checks.
 */
export class FakeAntro implements Antro {
  brandList: AntroBrand[] = [];
  accountList: AntroAccount[] = [];
  rules: Record<string, "ask" | "auto" | "off"> = {};
  content = new Map<string, AntroContent>();
  postEvents = new Map<string, PostEvent[]>();
  private n = 0;
  now = () => "2026-12-05T10:00:00Z";

  private id(prefix: string) { return `${prefix}_${++this.n}`; }

  async health() { return { version: "fake" }; }
  async brands() { return this.brandList; }
  async accounts() { return this.accountList; }

  async createContent(c: ContentInput): Promise<AntroContent> {
    const item: AntroContent = { id: this.id("c"), kind: c.kind, title: c.title, description: c.description, tags: c.tags, brand_id: c.brand_id, source_ref: c.source_ref, media: c.media.map((m) => ({ ...m })), posts: [] };
    this.content.set(item.id, item);
    for (const p of c.posts) this.newPost(item, p);
    return structuredClone(item);
  }

  private newPost(item: AntroContent, p: PostInput): AntroPost {
    if (!this.accountList.some((a) => a.id === p.account_id)) throw new AntroError("unknown_account", `no account ${p.account_id}`, 400);
    const post: AntroPost = { id: this.id("p"), account_id: p.account_id, state: "draft", title: p.title, caption: p.caption, settings: p.settings, release_at: p.release_at };
    item.posts.push(post);
    this.event(post, undefined, "draft", "agent:studio");
    return post;
  }

  async getContent(id: string) {
    const c = this.content.get(id);
    if (!c) throw new AntroError("not_found", `no content ${id}`, 404);
    return structuredClone(c);
  }

  async findBySourceRef(ref: string) {
    return [...this.content.values()].filter((c) => c.source_ref === ref).map((c) => structuredClone(c));
  }

  async updateContent(id: string, patch: Partial<Pick<ContentInput, "title" | "description" | "tags">>) {
    const c = this.content.get(id)!;
    if (c.posts.some((p) => p.state !== "draft" && p.state !== "vetoed")) throw new AntroError("not_draft", "item has submitted posts", 409);
    Object.assign(c, patch);
    return structuredClone(c);
  }

  async addMedia(id: string, media: MediaRef[]) {
    const c = this.content.get(id)!;
    c.media.push(...media);
    return structuredClone(c);
  }

  async addPosts(id: string, posts: PostInput[]) {
    const c = this.content.get(id)!;
    for (const p of posts) this.newPost(c, p);
    return structuredClone(c);
  }

  private find(postId: string): { item: AntroContent; post: AntroPost } {
    for (const item of this.content.values()) {
      const post = item.posts.find((p) => p.id === postId);
      if (post) return { item, post };
    }
    throw new AntroError("not_found", `no post ${postId}`, 404);
  }

  async updatePost(id: string, patch: Partial<Omit<PostInput, "account_id">>) {
    const { post } = this.find(id);
    if (!EDITABLE_STATES.includes(post.state)) throw new AntroError("not_editable", `post is ${post.state}`, 409);
    Object.assign(post, patch);
    // An agent's edit brings a vetoed post back to draft (§5.1).
    if (post.state === "vetoed") this.move(post, "draft", "agent:studio");
    return structuredClone(post);
  }

  async validatePost(id: string) {
    const { post } = this.find(id);
    const problems: string[] = [];
    if (!post.caption && !post.title) problems.push("caption or title required");
    return { problems };
  }

  async submit(postId: string): Promise<SubmitResult> {
    const { item, post } = this.find(postId);
    if (post.state !== "draft") throw new AntroError("not_draft", `post is ${post.state}`, 409);
    const acc = this.accountList.find((a) => a.id === post.account_id)!;
    const rule = this.rules[acc.brand_id] ?? "ask";
    if (rule === "off") throw new AntroError("agents_off", "agents are off for this account", 403);
    if (rule === "auto") {
      post.auto_approve_at = "2026-12-05T22:00:00Z";
      this.move(post, "veto_window", "agent:studio");
    } else this.move(post, "awaiting_approval", "agent:studio");
    void item;
    return { state: post.state, auto_approve_at: post.auto_approve_at };
  }

  async withdraw(postId: string): Promise<SubmitResult> {
    const { post } = this.find(postId);
    this.move(post, "draft", "agent:studio");
    return { state: post.state };
  }

  async events(postId: string) {
    return structuredClone(this.postEvents.get(postId) ?? []);
  }

  // ------------------------------------------------------------ the person, in antro
  approve(postId: string) { this.move(this.find(postId).post, "confirmed", "person"); }
  veto(postId: string, note: string) {
    const { post } = this.find(postId);
    post.veto_note = note;
    this.move(post, "vetoed", "person", note);
  }
  publish(postId: string, permalink: string) {
    const { post } = this.find(postId);
    post.permalink = permalink;
    this.move(post, "published", "system");
  }
  fail(postId: string, error: string) {
    const { post } = this.find(postId);
    post.error = error;
    this.move(post, "failed", "system", error);
  }
  personEdit(postId: string, patch: { title?: string; caption?: string }) { Object.assign(this.find(postId).post, patch); }

  private move(post: AntroPost, to: PostState, actor: string, message?: string) {
    this.event(post, post.state, to, actor, message);
    post.state = to;
  }
  private event(post: AntroPost, from: string | undefined, to: string, actor: string, message?: string) {
    const list = this.postEvents.get(post.id) ?? [];
    list.push({ at: this.now(), from_state: from, to_state: to, actor, message });
    this.postEvents.set(post.id, list);
  }
}
