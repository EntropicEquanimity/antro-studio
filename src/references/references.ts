import { promises as fs } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { kindInfo } from "../library/kinds.js";
import type { Library } from "../library/library.js";
import { normalizeFacets } from "../library/sidecar.js";
import type { Taxonomy, Violation } from "../library/taxonomy.js";
import type { Asset, AssetKind, FacetGroup, Facets, SearchHit, SearchQuery } from "../library/types.js";
import { slug } from "../util/ids.js";
import type { Analyzer } from "./analyzer.js";
import type { AudioAnalyzer } from "./audio.js";
import type { Transcriber } from "../transcribe/transcriber.js";
import type { Downloader } from "./downloader.js";

/** Where a reference is in its life: marked for a deep look, downloaded, measured, fully analyzed. */
export type DeepDiveStatus = "wanted" | "not-needed" | "downloaded" | "measured" | "analyzed";

export interface Verdict {
  rating?: number;
  why?: string;
  copy?: string;
  avoid?: string;
}

export interface AddFileOptions {
  url?: string;
  title?: string;
  slug?: string;
  /** Delete the media after analysis (the default policy: keep only stills and the breakdown). */
  deleteSource?: boolean;
  /** Transcribe speech (default true when a transcriber is configured). */
  transcribe?: boolean;
  addedBy?: string;
  /** What the downloader learned about the post (platform, uploader, caption, counts...). */
  source?: Record<string, unknown>;
}

/**
 * References, the hooks and style groups distilled from them (spec 4.1, 5.1 layer 3).
 * All three are document assets in the shared library, so they sort and search like
 * everything else. Styles group many references; a reference never gets a style of its own.
 */
export class References {
  constructor(
    private readonly library: Library,
    private readonly taxonomy: Taxonomy,
    private readonly analyzer: Analyzer,
    private readonly downloader: Downloader,
    private readonly audio?: AudioAnalyzer,
    private readonly transcriber?: Transcriber,
  ) {}

  /** Folder for a reference's kept stills: library/references/<slug>/ */
  stillsDir(id: string): string {
    return path.join(this.library.root, kindInfo("reference").folder, id.replace(/^ref_/, ""));
  }

  /** Measure a downloaded video, keep stills, and create (or refresh) its reference entry. */
  async addFile(file: string, o: AddFileOptions = {}): Promise<Asset> {
    const s = slug(o.slug ?? path.basename(file, path.extname(file)));
    const id = `ref_${s}`;
    const prev = await this.library.get(id);
    const { measured, stills } = await this.analyzer.analyze(file, this.stillsDir(id));
    const data = { ...(prev?.data ?? {}) } as Record<string, any>;
    data.source = { ...(data.source ?? {}), ...(o.source ?? {}), ...(o.url ? { url: o.url } : {}) };
    data.inputs = "full-video";
    data.measured = measured;
    data.media = stills.map((f) => `${kindInfo("reference").folder}/${s}/${f}`);
    // Agents cannot hear, so the audio is turned into text: beats, loudness shape, silences, transcript.
    const warnings: string[] = [];
    if (measured.hasAudio && this.audio) {
      try {
        data.audio = await this.audio.analyze(file, measured.cutTimesS);
      } catch (e) {
        warnings.push(`audio analysis failed: ${(e as Error).message}`);
      }
    }
    if (measured.hasAudio && this.transcriber && o.transcribe !== false) {
      try {
        const words = withoutLyrics(await this.transcriber.transcribe(file));
        data.transcript = {
          by: this.transcriber.name,
          text: words.map((w) => w.text).join("").trim(),
          words: words.map((w) => ({ t: w.text.trim(), s: Math.round(w.startMs) / 1000, e: Math.round(w.endMs) / 1000 })),
        };
      } catch (e) {
        warnings.push(`transcription failed: ${(e as Error).message}`);
      }
    }
    if (warnings.length) data.warnings = warnings;
    else delete data.warnings;
    data.deepDive = { ...(data.deepDive ?? {}), status: (data.deepDive?.status === "analyzed" ? "analyzed" : "measured") as DeepDiveStatus };
    data.verdict ??= emptyVerdict();
    const res = await this.library.putDocument({
      kind: "reference",
      slug: s,
      title: o.title ?? prev?.title ?? path.basename(file, path.extname(file)),
      facets: prev?.facets ?? {},
      data,
      addedBy: o.addedBy,
    });
    if (o.deleteSource) {
      await fs.rm(file, { force: true });
      await fs.rm(`${file}.16k.wav`, { force: true }); // the transcriber's audio copy
    }
    return res.asset;
  }

  /** Download with the configured downloader, then addFile with deleteSource (the video never outlives its analysis). */
  async addUrl(url: string, tmpDir: string, o: Omit<AddFileOptions, "url" | "deleteSource"> = {}): Promise<Asset> {
    const { file, info } = await this.downloader.download(url, tmpDir);
    // Signed CDN links expire within days and are noise in the library.
    if (info) delete info.thumbnail;
    try {
      return await this.addFile(file, { ...o, title: o.title ?? info?.title, url, source: info, deleteSource: true });
    } catch (e) {
      await fs.rm(file, { force: true });
      throw e;
    }
  }

  list(q: SearchQuery = {}): SearchHit[] {
    return this.library.search({ kind: "reference", limit: 500, ...q });
  }

  groupBy(facet: string, q: SearchQuery = {}): FacetGroup[] {
    return this.library.groupBy(facet, { kind: "reference", ...q });
  }

  /** The person's verdict. Only confirmed references count for the judge (decided 2026-12-04). */
  async setVerdict(id: string, v: Verdict): Promise<Asset> {
    const a = await this.library.get(id);
    if (!a || a.kind !== "reference") throw new Error(`no reference ${id}`);
    if (v.rating != null && !(v.rating >= 1 && v.rating <= 5)) throw new Error("rating is 1 to 5");
    const cur = ((a.data ?? {}) as any).verdict ?? emptyVerdict();
    const verdict = { ...cur, ...stripUndef(v) };
    verdict.confirmed = verdict.rating != null && Boolean(verdict.why);
    return this.library.update(id, { data: { ...(a.data ?? {}), verdict } });
  }

  async setFacets(id: string, facets: Facets, replace = false): Promise<{ asset: Asset; violations: Violation[] }> {
    const a = await this.library.get(id);
    if (!a) throw new Error(`no asset ${id}`);
    const next = normalizeFacets(replace ? facets : { ...(a.facets ?? {}), ...facets });
    const violations = this.taxonomy.check(next, await this.idChecker());
    if (violations.length) return { asset: a, violations };
    return { asset: await this.library.update(id, { facets: next }), violations };
  }

  /** Every hook, style and reference whose facets fall outside the vocabulary. */
  async check(): Promise<{ id: string; violations: Violation[] }[]> {
    const out: { id: string; violations: Violation[] }[] = [];
    const exists = await this.idChecker();
    for (const kind of ["reference", "style", "hook"] as AssetKind[]) {
      for (const h of this.library.search({ kind, limit: 10_000 })) {
        const v = this.taxonomy.check(h.facets, exists);
        if (v.length) out.push({ id: h.id, violations: v });
      }
    }
    return out;
  }

  /**
   * Import breakdowns written as plain YAML (the format agents produce by hand or from the
   * browser): <dir>/references/*.yaml, styles/*.yaml, hooks/*.yaml and media/<old id>/ stills.
   * Ids are normalised to library ids and every cross-link is rewritten to match.
   */
  async importDir(dir: string, addedBy = "person"): Promise<ImportReport> {
    const read = async (sub: string) => {
      const d = path.join(dir, sub);
      const files = await fs.readdir(d).catch(() => [] as string[]);
      const out: Record<string, any>[] = [];
      for (const f of files.sort()) if (/\.ya?ml$/.test(f)) out.push(YAML.parse(await fs.readFile(path.join(d, f), "utf8")));
      return out;
    };
    const refs = await read("references");
    const styles = await read("styles");
    const hooks = await read("hooks");

    const idMap = new Map<string, string>();
    const mapId = (kind: AssetKind, old: string) => {
      const s = slug(String(old).replace(/^[a-z]{3}_/, ""));
      const id = `${kindInfo(kind).prefix}_${s}`;
      idMap.set(old, id);
      return { s, id };
    };
    for (const r of refs) mapId("reference", r.id);
    for (const s of styles) mapId("style", s.id);
    for (const h of hooks) mapId("hook", h.id);
    const remap = (v: unknown): unknown =>
      typeof v === "string" ? idMap.get(v) ?? v : Array.isArray(v) ? v.map(remap) : v;

    const report: ImportReport = { added: [], updated: [], violations: [] };
    const put = async (kind: AssetKind, raw: Record<string, any>, title: string, extraFacets: Facets = {}) => {
      const { s, id } = mapId(kind, raw.id);
      const { id: _id, kind: _k, title: _t, description, facets, ...rest } = raw;
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rest)) {
        data[k] = ["style", "hooks", "members", "examples"].includes(k) ? remap(v) : v;
      }
      if (kind === "reference" && raw.media === undefined) {
        const copied = await this.copyStills(path.join(dir, "media", raw.id), id);
        if (copied.length) data.media = copied;
      } else if (kind === "reference" && Array.isArray(raw.media)) {
        data.media = await this.copyStills(path.join(dir, "media", raw.id), id);
      }
      const f = normalizeFacets({ ...(facets ?? {}), ...extraFacets });
      const res = await this.library.putDocument({ kind, slug: s, title, description, facets: f, data, addedBy });
      (res.status === "added" ? report.added : report.updated).push(id);
      pending.push({ id, f });
    };
    const pending: { id: string; f: Facets }[] = [];

    for (const r of refs) {
      const style = r.style ? [String(remap(r.style))] : [];
      // Group membership is a facet too, so `ref list --by style` works.
      await put("reference", r, r.title ?? refTitle(r), style.length ? { style } : {});
    }
    for (const s of styles) await put("style", s, s.title);
    for (const h of hooks) await put("hook", h, h.title);
    // Checked after everything is in, so a reference may name a style imported after it.
    const exists = await this.idChecker();
    for (const { id, f } of pending) {
      const v = this.taxonomy.check(f, exists);
      if (v.length) report.violations.push({ id, violations: v });
    }
    return report;
  }

  private async idChecker(): Promise<(id: string) => boolean> {
    const ids = new Set(this.library.search({ limit: 100_000 }).map((h) => h.id));
    return (id) => ids.has(id);
  }

  private async copyStills(from: string, id: string): Promise<string[]> {
    const files = await fs.readdir(from).catch(() => [] as string[]);
    const dest = this.stillsDir(id);
    const out: string[] = [];
    for (const f of files.sort()) {
      if (!/\.(jpe?g|png|webp)$/i.test(f)) continue;
      await fs.mkdir(dest, { recursive: true });
      await fs.copyFile(path.join(from, f), path.join(dest, f));
      out.push(path.relative(this.library.root, path.join(dest, f)).split(path.sep).join("/"));
    }
    return out;
  }
}

export interface ImportReport {
  added: string[];
  updated: string[];
  violations: { id: string; violations: Violation[] }[];
}

/**
 * Speech-to-text also transcribes songs (marked with ♪). Song lyrics are someone else's work and
 * usually misheard, so they are replaced by one marker per sung passage; dialogue is kept.
 */
export function withoutLyrics<W extends { text: string; startMs: number; endMs: number }>(words: W[]): W[] {
  const out: W[] = [];
  let inSong = false;
  for (const w of words) {
    const notes = (w.text.match(/♪/g) ?? []).length;
    if (inSong || notes) {
      if (!inSong && notes) out.push({ ...w, text: " [♪ sung lyrics omitted]" });
      if (notes % 2 === 1) inSong = !inSong;
      continue;
    }
    out.push(w);
  }
  return out;
}

function refTitle(r: Record<string, any>): string {
  const who = r.creator ? `${r.creator}: ` : "";
  const cap = String(r.caption ?? r.notes ?? r.id).replace(/\s+/g, " ").trim();
  return `${who}${cap.length > 50 ? cap.slice(0, 47) + "..." : cap}`;
}

function emptyVerdict() {
  return { rating: null, why: null, copy: null, avoid: null, confirmed: false };
}

function stripUndef<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
