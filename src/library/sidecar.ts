import { promises as fs } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { Asset, MetadataStore, StoredAsset } from "./types.js";

export const META_SUFFIX = ".meta.yaml";

/**
 * Asset metadata as YAML sidecar files next to each media file:
 *   library/music/neon-drive.mp3
 *   library/music/neon-drive.mp3.meta.yaml
 * The person can edit these by hand; the index is rebuilt from them.
 */
export class SidecarStore implements MetadataStore {
  constructor(private readonly root: string) {}

  metaPathFor(file: string): string {
    return path.join(this.root, file) + META_SUFFIX;
  }

  async read(metaPath: string): Promise<Asset> {
    const raw = YAML.parse(await fs.readFile(metaPath, "utf8")) ?? {};
    return normalize(raw);
  }

  async write(asset: Asset): Promise<string> {
    const p = this.metaPathFor(asset.file);
    await fs.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    await fs.writeFile(tmp, YAML.stringify(asset, { lineWidth: 0 }), "utf8");
    await fs.rename(tmp, p);
    return p;
  }

  async scan(): Promise<StoredAsset[]> {
    const out: StoredAsset[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (e: any) {
        if (e.code === "ENOENT") return;
        throw e;
      }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue; // .index and other hidden folders
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full);
        else if (e.name.endsWith(META_SUFFIX)) {
          try {
            out.push({ asset: await this.read(full), metaPath: full });
          } catch (err) {
            // One broken hand-edited file should not hide the rest of the library.
            process.emitWarning(`skipping unreadable metadata ${full}: ${(err as Error).message}`);
          }
        }
      }
    };
    await walk(this.root);
    return out;
  }
}

/** Fill defaults so older or hand-written files still load. */
function normalize(raw: any): Asset {
  if (!raw.id || !raw.kind || !raw.file) throw new Error("metadata needs id, kind and file");
  return {
    id: String(raw.id),
    kind: raw.kind,
    file: String(raw.file),
    title: String(raw.title ?? path.basename(String(raw.file))),
    tags: arr(raw.tags),
    mood: arr(raw.mood),
    description: raw.description ?? undefined,
    brands: arr(raw.brands),
    sha256: String(raw.sha256 ?? ""),
    bytes: Number(raw.bytes ?? 0),
    addedAt: String(raw.addedAt ?? ""),
    addedBy: String(raw.addedBy ?? "person"),
    probe: raw.probe ?? {},
    license: { status: "unknown", ...(raw.license ?? {}) },
    uses: Array.isArray(raw.uses) ? raw.uses : [],
    ...(raw.facets && typeof raw.facets === "object" ? { facets: normalizeFacets(raw.facets) } : {}),
    ...(raw.data && typeof raw.data === "object" ? { data: raw.data } : {}),
  };
}

/** Facet values are always string lists, whatever was hand-written: "funny" -> ["funny"], 3 -> ["3"]. */
export function normalizeFacets(raw: Record<string, unknown>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    const vals = (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    if (vals.length) out[k] = [...new Set(vals)];
  }
  return out;
}

function arr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string" && v.trim()) return v.split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}
