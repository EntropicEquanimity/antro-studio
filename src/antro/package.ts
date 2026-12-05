import { parseFrontMatter } from "../util/frontmatter.js";
import { charCount, hashtags, isPlatform, PLATFORMS } from "./platforms.js";
import type { Platform } from "./types.js";

/**
 * package.md (stage "package"): what goes to antro. Front matter:
 *
 *   title: I spent 3 days on one jump
 *   description: |
 *     Wall jumps finally feel right. ...
 *   tags: [gamedev, indiedev, unity]
 *   thumbnail: review/pack/frames/f03.jpg     # optional, relative to the project folder
 *   youtube: { title: "...", caption: "..." } # optional per-platform overrides
 *   instagram: { caption: "..." }
 *
 * The body is the rationale antro shows the person next to each post.
 */
export interface PackageDoc {
  title: string;
  description: string;
  tags: string[];
  thumbnail?: string;
  overrides: Partial<Record<Platform, { title?: string; caption?: string }>>;
  rationale: string;
}

export function parsePackage(text: string): PackageDoc {
  const { data, body } = parseFrontMatter<any>(text);
  const overrides: PackageDoc["overrides"] = {};
  for (const [k, v] of Object.entries(data ?? {})) {
    if (isPlatform(k) && v && typeof v === "object") overrides[k] = { title: (v as any).title, caption: (v as any).caption };
  }
  return {
    title: String(data?.title ?? "").trim(),
    description: String(data?.description ?? "").trim(),
    tags: Array.isArray(data?.tags) ? data.tags.map((t: unknown) => String(t).replace(/^#/, "").trim()).filter(Boolean) : [],
    thumbnail: data?.thumbnail ? String(data.thumbnail) : undefined,
    overrides,
    rationale: body.trim(),
  };
}

/** The title and caption one platform gets: its override, else the package's own text. */
export function postText(pkg: PackageDoc, platform: Platform, aiMusicNote?: string): { title?: string; caption: string } {
  const lim = PLATFORMS[platform];
  const o = pkg.overrides[platform] ?? {};
  let caption = o.caption ?? (lim.hasTitle ? pkg.description : platform === "x" ? pkg.title : `${pkg.title}\n\n${pkg.description}`.trim());
  if (!o.caption && !lim.hasTitle && pkg.tags.length) {
    const tags = pkg.tags.slice(0, lim.hashtags ?? pkg.tags.length).map((t) => `#${t.replace(/\s+/g, "")}`).join(" ");
    caption = `${caption}\n\n${tags}`;
  }
  if (aiMusicNote && !caption.toLowerCase().includes(aiMusicNote.toLowerCase())) caption = `${caption}\n\n${aiMusicNote}`;
  return { title: lim.hasTitle ? (o.title ?? pkg.title) : undefined, caption: caption.trim() };
}

export interface PackageCheck {
  id: string;
  pass: boolean;
  message: string;
}

/** Hard checks on the package for the platforms it goes to. */
export function checkPackage(pkg: PackageDoc, platforms: Platform[], aiMusicNote?: string): PackageCheck[] {
  const out: PackageCheck[] = [];
  out.push({ id: "title", pass: pkg.title.length > 0, message: pkg.title ? `title: ${charCount(pkg.title)} characters` : "package.md needs a title" });
  out.push({ id: "description", pass: pkg.description.length > 0, message: pkg.description ? "description present" : "package.md needs a description" });
  for (const p of [...new Set(platforms)]) {
    const lim = PLATFORMS[p];
    const t = postText(pkg, p, aiMusicNote);
    if (lim.title && t.title !== undefined) {
      const n = charCount(t.title);
      out.push({ id: `${p}-title`, pass: n <= lim.title, message: `${p} title ${n}/${lim.title} characters` });
    }
    const n = charCount(t.caption);
    out.push({ id: `${p}-caption`, pass: n <= lim.caption, message: `${p} ${lim.hasTitle ? "description" : "caption"} ${n}/${lim.caption} characters${n > lim.caption ? `; add a shorter "${p}: { caption: ... }" to package.md` : ""}` });
    if (lim.hashtags) {
      const h = hashtags(t.caption).length;
      out.push({ id: `${p}-hashtags`, pass: h <= lim.hashtags, message: `${p} hashtags ${h}/${lim.hashtags}` });
    }
  }
  return out;
}
