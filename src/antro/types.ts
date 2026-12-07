/**
 * The parts of antro's agent API the studio uses (antro docs/SPEC.md §4, §5, §11, §12).
 * The studio only talks to antro through the Antro interface, so an API change touches one file.
 */
export type AntroFormat = "long" | "short" | "carousel";
export type Platform = "youtube" | "instagram" | "facebook" | "x" | "tiktok";

export type PostState =
  | "draft" | "awaiting_approval" | "veto_window" | "vetoed" | "confirmed" | "uploading"
  | "scheduled_platform" | "queued_app" | "publishing" | "published" | "awaiting_manual"
  | "logged" | "failed" | "cancelled";

/** Live or done: the post went out (or was posted by hand and logged). */
export const LIVE_STATES: PostState[] = ["published", "logged"];
/** States an agent may still edit or resubmit (antro §5.3). */
export const EDITABLE_STATES: PostState[] = ["draft", "awaiting_approval", "veto_window", "vetoed"];

export interface AntroBrandProfile {
  niche?: string;
  audience?: string;
  tone?: string;
  languages?: string[];
  exampleChannels?: string[];
  topics?: string[];
  notes?: string;
}

export interface AntroBrand {
  id: string;
  name: string;
  profile?: AntroBrandProfile;
}

export interface AntroAccount {
  id: string;
  brand_id: string;
  platform: Platform | string;
  handle: string;
  display_name?: string;
  mode: "auto" | "manual";
  status: "connected" | "needs_reauth" | "not_connected" | "disabled" | string;
}

export interface MediaRef {
  path: string;
  role: "main" | "thumbnail" | "carousel_slide";
}

export interface PostInput {
  account_id: string;
  title?: string;
  caption?: string;
  settings?: Record<string, unknown>;
  /** Left out: antro's default (the person chose this for S4). */
  release_at?: string;
  rationale?: string;
}

export interface ContentInput {
  kind: AntroFormat;
  title: string;
  description: string;
  tags: string[];
  brand_id: string;
  source_ref: string;
  media: MediaRef[];
  posts: PostInput[];
}

export interface AntroPost {
  id: string;
  account_id: string;
  state: PostState;
  title?: string;
  caption?: string;
  settings?: Record<string, unknown>;
  release_at?: string;
  auto_approve_at?: string;
  permalink?: string;
  error?: string;
  veto_note?: string;
}

export interface AntroContent {
  id: string;
  kind: AntroFormat;
  title: string;
  description: string;
  tags: string[];
  brand_id?: string;
  source_ref?: string;
  media: (MediaRef & { id?: string })[];
  posts: AntroPost[];
}

export interface PostEvent {
  at: string;
  from_state?: string;
  to_state: string;
  actor: string;
  message?: string;
}

export interface SubmitResult {
  state: PostState;
  auto_approve_at?: string;
}

export interface Antro {
  health(): Promise<{ version?: string }>;
  brands(): Promise<AntroBrand[]>;
  accounts(): Promise<AntroAccount[]>;
  createContent(c: ContentInput): Promise<AntroContent>;
  getContent(id: string): Promise<AntroContent>;
  /** Content items whose source_ref matches (the studio's own: "studio:<project id>"). */
  findBySourceRef(ref: string): Promise<AntroContent[]>;
  updateContent(id: string, patch: Partial<Pick<ContentInput, "title" | "description" | "tags">>): Promise<AntroContent>;
  addMedia(id: string, media: MediaRef[]): Promise<AntroContent>;
  addPosts(id: string, posts: PostInput[]): Promise<AntroContent>;
  updatePost(id: string, patch: Partial<Omit<PostInput, "account_id">>): Promise<AntroPost>;
  validatePost(id: string): Promise<{ problems: string[] }>;
  submit(postId: string): Promise<SubmitResult>;
  withdraw(postId: string): Promise<SubmitResult>;
  events(postId: string): Promise<PostEvent[]>;
}

export class AntroError extends Error {
  constructor(readonly code: string, message: string, readonly status?: number) {
    super(message);
  }
}
