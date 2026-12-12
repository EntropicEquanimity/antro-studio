// Core library types and the interfaces that the library service depends on.
// Concrete implementations (sidecar files, ffprobe, SQLite) plug in through these,
// chosen in one place: src/app/compose.ts.

export type AssetKind =
  | "music"
  | "sfx"
  | "voice"
  | "footage"
  | "image"
  | "font"
  | "motion"
  | "transition"
  | "caption"
  | "hook"
  | "style"
  | "reference"
  | "rubric"
  | "research";

/** How sure we are that an asset may be used in published, possibly monetized, content. */
export type LicenseStatus = "ok" | "attribution" | "restricted" | "unknown";

export interface License {
  status: LicenseStatus;
  /** e.g. "generated-by-owner", "cc0", "youtube-audio-library", "pixabay", "purchased" */
  type?: string;
  source?: string;
  url?: string;
  /** Text to put in the description when attribution is required. */
  attribution?: string;
  /** Receipt, download page, or generation record (prompt, date). */
  proof?: string;
  notes?: string;
}

/** Technical facts the studio measures itself. All optional: not every file has all of them. */
export interface Probe {
  durationMs?: number;
  width?: number;
  height?: number;
  fps?: number;
  codec?: string;
  sampleRate?: number;
  channels?: number;
  /** Integrated loudness, LUFS (EBU R128). */
  loudnessLufs?: number;
  /** True peak, dBTP. */
  truePeakDb?: number;
  /** Filled in later (S1) by a tempo detector. */
  bpm?: number;
}

export interface AssetUse {
  at: string; // RFC 3339
  project: string;
  account?: string;
}

/** One library asset. Stored as a YAML sidecar next to the media file: <file>.meta.yaml */
export interface Asset {
  id: string;
  kind: AssetKind;
  /** Path of the media file relative to the library root, with forward slashes. */
  file: string;
  title: string;
  tags: string[];
  mood: string[];
  description?: string;
  /** Brand hints for search. Never a restriction: every brand may use every asset. */
  brands: string[];
  sha256: string;
  bytes: number;
  addedAt: string;
  addedBy: string; // "person" | "agent:<name>"
  probe: Probe;
  license: License;
  uses: AssetUse[];
  /**
   * Sortable dimensions with values from the fixed vocabulary (library/taxonomy.yaml),
   * e.g. { "hook.type": ["cold-open-deadpan"], tone: ["funny", "chaotic"] }.
   */
  facets?: Facets;
  /** Kind-specific content, e.g. a reference's breakdown or a style's recipe. Free form. */
  data?: Record<string, unknown>;
}

export type Facets = Record<string, string[]>;

export interface StoredAsset {
  asset: Asset;
  /** Absolute path of the sidecar file. */
  metaPath: string;
}

/** Reads and writes asset metadata. Files are the source of truth. */
export interface MetadataStore {
  read(metaPath: string): Promise<Asset>;
  write(asset: Asset): Promise<string>;
  /** Every asset under the library root. */
  scan(): Promise<StoredAsset[]>;
  metaPathFor(file: string): string;
}

/** Measures technical facts of a media file. */
export interface Prober {
  probe(absPath: string): Promise<Probe>;
}

export interface SearchQuery {
  kind?: AssetKind;
  /** Free text over title, tags, mood, description. */
  text?: string;
  /** All of these tags must be present. */
  tags?: string[];
  mood?: string[];
  minDurationMs?: number;
  maxDurationMs?: number;
  /** Only assets whose licence allows publishing (status ok or attribution). */
  publishable?: boolean;
  /** Prefer assets not used recently on this account. */
  account?: string;
  /**
   * Facet filters. Different facets must all match; several values for one facet
   * match any of them. { tone: ["funny"], fit: ["brand-emg", "either"] }
   */
  facets?: Facets;
  limit?: number;
}

export interface SearchHit {
  id: string;
  kind: AssetKind;
  title: string;
  file: string;
  tags: string[];
  mood: string[];
  durationMs?: number;
  licenseStatus: LicenseStatus;
  lastUsedAt?: string;
  useCount: number;
  facets: Facets;
}

export interface FacetGroup {
  value: string;
  count: number;
  ids: string[];
}

/** Fast search over the library. Always rebuildable from the MetadataStore. */
export interface LibraryIndex {
  rebuild(assets: Asset[]): void;
  upsert(asset: Asset): void;
  search(q: SearchQuery): SearchHit[];
  /** Assets matching the query, grouped by the values of one facet (most common first). */
  groupBy(facet: string, q: SearchQuery): FacetGroup[];
  count(): number;
  close(): void;
}
