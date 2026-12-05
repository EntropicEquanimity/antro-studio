import { promises as fs } from "node:fs";
import path from "node:path";
import { assetId, sha256File, slug } from "../util/ids.js";
import type { Clock } from "../util/clock.js";
import { guessKind, kindInfo, MEDIA_EXTENSIONS } from "./kinds.js";
import { META_SUFFIX } from "./sidecar.js";
import type {
  Asset, AssetKind, FacetGroup, Facets, LibraryIndex, License, MetadataStore, Prober, SearchHit, SearchQuery,
} from "./types.js";

/** Kinds that are written knowledge rather than media: the sidecar is the whole asset. */
export const DOCUMENT_KINDS: readonly AssetKind[] = ["hook", "style", "reference", "rubric", "research"];

export interface DocumentInput {
  kind: AssetKind;
  /** Readable, stable name; the id becomes <prefix>_<slug>. */
  slug: string;
  title: string;
  description?: string;
  tags?: string[];
  mood?: string[];
  brands?: string[];
  facets?: Facets;
  data?: Record<string, unknown>;
  license?: Partial<License>;
  addedBy?: string;
}

export interface AddOptions {
  kind?: AssetKind;
  title?: string;
  tags?: string[];
  mood?: string[];
  brands?: string[];
  description?: string;
  license?: Partial<License>;
  addedBy?: string;
  /** Move instead of copy when the file is outside the library. Default: copy. */
  move?: boolean;
}

export type AddOutcome =
  | { status: "added"; asset: Asset }
  | { status: "exists"; asset: Asset }
  | { status: "skipped"; file: string; reason: string };

/**
 * The library service. Depends only on interfaces, so the metadata format,
 * the prober and the index can each be swapped (see src/app/compose.ts).
 */
export class Library {
  constructor(
    readonly root: string,
    private readonly meta: MetadataStore,
    private readonly index: LibraryIndex,
    private readonly prober: Prober,
    private readonly clock: Clock,
  ) {}

  /** Add files or whole folders. Files already inside the library are registered in place. */
  async add(inputs: string[], opts: AddOptions = {}): Promise<AddOutcome[]> {
    const files: string[] = [];
    for (const input of inputs) files.push(...(await expand(path.resolve(input))));
    const known = new Map((await this.meta.scan()).map((s) => [s.asset.id, s.asset]));
    const out: AddOutcome[] = [];
    for (const f of files) {
      try {
        out.push(await this.addOne(f, opts, known));
      } catch (e) {
        out.push({ status: "skipped", file: f, reason: (e as Error).message });
      }
    }
    return out;
  }

  private async addOne(abs: string, opts: AddOptions, known: Map<string, Asset>): Promise<AddOutcome> {
    const kind = opts.kind ?? guessKind(abs);
    if (!kind) return { status: "skipped", file: abs, reason: "unknown file type; pass --kind" };
    const info = kindInfo(kind);
    const sha = await sha256File(abs);
    const id = assetId(info.prefix, sha);
    const existing = known.get(id);
    if (existing) return { status: "exists", asset: existing };

    // Place the file under library/<folder>/ unless it is already inside the library.
    let dest = abs;
    if (!isInside(this.root, abs)) {
      const ext = path.extname(abs).toLowerCase();
      const base = slug(path.basename(abs, path.extname(abs))) || id;
      dest = path.join(this.root, info.folder, `${base}${ext}`);
      if (await exists(dest)) dest = path.join(this.root, info.folder, `${base}-${id}${ext}`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      if (opts.move) await moveFile(abs, dest);
      else await fs.copyFile(abs, dest);
    }

    const stat = await fs.stat(dest);
    const probe = await this.prober.probe(dest).catch(() => ({}));
    const asset: Asset = {
      id,
      kind,
      file: path.relative(this.root, dest).split(path.sep).join("/"),
      title: opts.title ?? titleFrom(abs),
      tags: opts.tags ?? [],
      mood: opts.mood ?? [],
      description: opts.description,
      brands: opts.brands ?? [],
      sha256: sha,
      bytes: stat.size,
      addedAt: this.clock.now().toISOString(),
      addedBy: opts.addedBy ?? "person",
      probe,
      license: { status: "unknown", ...stripUndefined(opts.license ?? {}) },
      uses: [],
    };
    if (asset.description === undefined) delete asset.description;
    await this.meta.write(asset);
    this.index.upsert(asset);
    known.set(id, asset);
    return { status: "added", asset };
  }

  /**
   * Create or replace a document asset (hook, style, reference, rubric). These have no media
   * file: `file` is a logical path and the sidecar library/<folder>/<slug>.meta.yaml holds it all.
   * Re-adding the same slug keeps addedAt and the use history.
   */
  async putDocument(input: DocumentInput): Promise<{ status: "added" | "updated"; asset: Asset }> {
    if (!DOCUMENT_KINDS.includes(input.kind)) throw new Error(`${input.kind} is a media kind; use add`);
    const info = kindInfo(input.kind);
    const s = slug(input.slug);
    if (!s) throw new Error("document needs a slug");
    const id = `${info.prefix}_${s}`;
    const prev = await this.get(id);
    const asset: Asset = {
      id,
      kind: input.kind,
      file: `${info.folder}/${s}`,
      title: input.title,
      tags: input.tags ?? prev?.tags ?? [],
      mood: input.mood ?? prev?.mood ?? [],
      description: input.description ?? prev?.description,
      brands: input.brands ?? prev?.brands ?? [],
      sha256: "",
      bytes: 0,
      addedAt: prev?.addedAt ?? this.clock.now().toISOString(),
      addedBy: prev?.addedBy ?? input.addedBy ?? "person",
      probe: {},
      // Written knowledge we made ourselves: nothing to license unless the caller says otherwise.
      license: { status: "ok", type: "own-notes", ...stripUndefined(input.license ?? {}) },
      uses: prev?.uses ?? [],
      facets: input.facets ?? prev?.facets ?? {},
      data: input.data ?? prev?.data ?? {},
    };
    if (asset.description === undefined) delete asset.description;
    await this.meta.write(asset);
    this.index.upsert(asset);
    return { status: prev ? "updated" : "added", asset };
  }

  search(q: SearchQuery): SearchHit[] {
    return this.index.search(q);
  }

  groupBy(facet: string, q: SearchQuery = {}): FacetGroup[] {
    return this.index.groupBy(facet, q);
  }

  async get(id: string): Promise<Asset | undefined> {
    return (await this.meta.scan()).find((s) => s.asset.id === id)?.asset;
  }

  /** Change tags, mood, licence etc. Writes the sidecar, then the index. */
  async update(id: string, patch: Partial<Omit<Asset, "id" | "file" | "sha256">>): Promise<Asset> {
    const a = await this.get(id);
    if (!a) throw new Error(`no asset ${id}`);
    const next: Asset = { ...a, ...patch, license: { ...a.license, ...(patch.license ?? {}) } };
    await this.meta.write(next);
    this.index.upsert(next);
    return next;
  }

  async recordUse(id: string, project: string, account?: string): Promise<void> {
    const a = await this.get(id);
    if (!a) throw new Error(`no asset ${id}`);
    a.uses.push({ at: this.clock.now().toISOString(), project, ...(account ? { account } : {}) });
    await this.meta.write(a);
    this.index.upsert(a);
  }

  /** Rebuild the index from the sidecar files. Returns the number of assets. */
  async reindex(): Promise<number> {
    const all = (await this.meta.scan()).map((s) => s.asset);
    this.index.rebuild(all);
    return all.length;
  }
}

async function expand(abs: string): Promise<string[]> {
  const st = await fs.stat(abs);
  if (st.isFile()) return [abs];
  const out: string[] = [];
  for (const e of await fs.readdir(abs, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(abs, e.name);
    if (e.isDirectory()) out.push(...(await expand(full)));
    else if (!e.name.endsWith(META_SUFFIX) && MEDIA_EXTENSIONS.has(path.extname(e.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out.sort();
}

function isInside(root: string, p: string): boolean {
  const rel = path.relative(path.resolve(root), p);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true, () => false);
}

async function moveFile(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to);
  } catch (e: any) {
    if (e.code !== "EXDEV") throw e; // different drive: copy then delete
    await fs.copyFile(from, to);
    await fs.unlink(from);
  }
}

function titleFrom(file: string): string {
  return path.basename(file, path.extname(file)).replace(/[_-]+/g, " ").trim();
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
