import { promises as fs } from "node:fs";
import path from "node:path";
import type { Library } from "../library/library.js";
import type { Timeline } from "../timeline/types.js";
import type { Review, Rubric } from "./rubric.js";
import { runHidden } from "../util/proc.js";

const run = runHidden;

export type PackRunner = (
  file: string,
  args: readonly string[],
  opts?: object,
) => Promise<{ stdout: string; stderr: string }>;

export interface PackReference {
  id: string;
  title: string;
  rating?: number | null;
  why?: string | null;
  copy?: string | null;
  avoid?: string | null;
  stills: string[];
  facets: Record<string, string[]>;
}

export interface PackInput {
  project: { id: string; title: string; brand: string; format: string; language?: string };
  round: number;
  maxRounds: number;
  video: string;
  timeline?: Timeline;
  rubric: Rubric;
  checks?: { pass: boolean; results: { id: string; pass: boolean; severity: string; message: string }[] };
  scriptText?: string;
  references: PackReference[];
  picks: { topic: string; chosen: string; rejected: string[]; reason?: string }[];
  lessons?: string;
  previous: Review[];
  outDir: string;
  ffmpeg: string;
  ffprobe?: string;
  /** Optional process runner (tests can replace ffmpeg/ffprobe without spawning). */
  runner?: PackRunner;
}

export interface Frame {
  file: string;
  atS: number;
  /** What the timeline says is on screen then (empty when rendered outside the studio). */
  shows: string;
}

export interface AudioLevels {
  stepS: number;
  rmsDb: number[];
  /** Stretches quieter than -45 dB RMS for 1 s or more. */
  quiet: { fromS: number; toS: number }[];
}

interface VideoMeta {
  durationMs: number;
  width?: number;
  height?: number;
}

async function probeVideo(ffprobe: string, video: string, exec: PackRunner): Promise<Partial<VideoMeta>> {
  try {
    const { stdout } = await exec(ffprobe, [
      "-v", "error", "-print_format", "json", "-show_format", "-show_streams", video,
    ], { maxBuffer: 16 * 1024 * 1024 });
    const info = JSON.parse(stdout);
    const streams: any[] = info.streams ?? [];
    const vs = streams.find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
    const dur = Number(info.format?.duration);
    return {
      durationMs: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 1000) : undefined,
      width: typeof vs?.width === "number" ? vs.width : undefined,
      height: typeof vs?.height === "number" ? vs.height : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * The review pack (spec 5.2): Claude reads images and text, not video, so the studio turns a
 * render into frames at every cut and every ~1.5 s, a contact sheet, a timed transcript,
 * audio levels and the timeline, next to the rubric, references, past picks and lessons.
 */
export async function buildReviewPack(i: PackInput): Promise<{ dir: string; index: string; frames: Frame[]; audio: AudioLevels }> {
  await fs.rm(i.outDir, { recursive: true, force: true });
  await fs.mkdir(i.outDir, { recursive: true });
  const exec: PackRunner = i.runner ?? ((file, args, opts) => run(file, args, opts) as Promise<{ stdout: string; stderr: string }>);
  const t = i.timeline;
  const audio = await audioLevels(i.ffmpeg, i.video, 0.5, exec);
  const probed = t ? undefined : await probeVideo(i.ffprobe ?? "ffprobe", i.video, exec);
  const meta: VideoMeta = t
    ? { durationMs: t.durationMs, width: t.width, height: t.height }
    : {
        durationMs: probed?.durationMs ?? Math.round(audio.rmsDb.length * audio.stepS * 1000),
        width: probed?.width,
        height: probed?.height,
      };
  const durS = meta.durationMs / 1000;

  const frames: Frame[] = [];
  for (const atS of frameTimes(t ?? { durationMs: meta.durationMs })) {
    const file = `frame-${atS.toFixed(1).padStart(5, "0")}s.jpg`;
    await exec(i.ffmpeg, ["-v", "error", "-y", "-ss", String(atS), "-i", i.video, "-frames:v", "1", "-vf", "scale=-2:720", "-q:v", "3", path.join(i.outDir, file)]);
    frames.push({ file, atS, shows: t ? describeAt(t, atS * 1000) : "" });
  }
  const rows = Math.max(1, Math.ceil(Math.max(1, Math.floor(durS)) / 8));
  await exec(i.ffmpeg, ["-v", "error", "-y", "-i", i.video, "-vf", `fps=1,scale=180:-2,tile=8x${rows}`, "-frames:v", "1", "-q:v", "4", path.join(i.outDir, "contact-sheet.jpg")]);
  await exec(i.ffmpeg, ["-v", "error", "-y", "-i", i.video, "-filter_complex", "showwavespic=s=1600x240:split_channels=0:colors=#ffd23f", "-frames:v", "1", path.join(i.outDir, "waveform.png")]).catch(() => undefined);

  const pack = { ...i, frames, audio, ffmpeg: undefined, ffprobe: undefined, outDir: undefined, runner: undefined };
  await fs.writeFile(path.join(i.outDir, "pack.json"), JSON.stringify(pack, null, 2) + "\n", "utf8");
  const index = path.join(i.outDir, "pack.md");
  await fs.writeFile(index, packMarkdown(i, frames, audio, meta), "utf8");
  return { dir: i.outDir, index, frames, audio };
}

/** A frame just after every cut (when a timeline is given), plus one every 1.5 s, at least 0.4 s apart. */
export function frameTimes(t: Timeline | { durationMs: number; video?: { atMs: number }[] }): number[] {
  const end = Math.max(0, t.durationMs / 1000 - 0.1);
  const want = [0.2, ...(t.video ?? []).map((c) => c.atMs / 1000 + 0.25)];
  for (let s = 1.5; s < end; s += 1.5) want.push(s);
  const out: number[] = [];
  for (const s of want.map((x) => Math.round(Math.min(x, end) * 10) / 10).sort((a, b) => a - b)) {
    if (!out.some((x) => Math.abs(x - s) < 0.4)) out.push(s);
  }
  return out;
}

export function describeAt(t: Timeline, ms: number): string {
  const parts: string[] = [];
  const clip = t.video.find((c) => ms >= c.atMs && ms < c.atMs + c.durationMs);
  if (clip) parts.push(`clip ${path.basename(clip.src)} @${((clip.trimStartMs + ms - clip.atMs) / 1000).toFixed(1)}s`);
  const title = t.overlays.find((o) => ms >= o.atMs && ms < o.atMs + o.durationMs);
  if (title) parts.push(`title "${title.text}"`);
  const words = t.captions.filter((w) => w.endMs > ms - 600 && w.startMs < ms + 600).map((w) => w.text).join("").trim();
  if (words) parts.push(`saying "${words}"`);
  return parts.join("; ") || "nothing on the timeline";
}

export async function audioLevels(ffmpeg: string, file: string, stepS = 0.5, exec?: PackRunner): Promise<AudioLevels> {
  const call: PackRunner = exec ?? ((f, a, o) => run(f, a, o) as Promise<{ stdout: string; stderr: string }>);
  const { stdout } = await call(ffmpeg, [
    "-hide_banner", "-nostats", "-i", file, "-vn", "-af",
    `aresample=48000,asetnsamples=n=${Math.round(48000 * stepS)},astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
    "-f", "null", "-",
  ], { maxBuffer: 64 * 1024 * 1024 }).catch(() => ({ stdout: "" }));
  const rmsDb = [...stdout.matchAll(/RMS_level=(-?[\d.]+|-inf)/g)].map((m) => (m[1] === "-inf" ? -120 : Math.round(Number(m[1]) * 10) / 10));
  const quiet: { fromS: number; toS: number }[] = [];
  let start = -1;
  rmsDb.forEach((db, k) => {
    if (db < -45 && start < 0) start = k;
    if ((db >= -45 || k === rmsDb.length - 1) && start >= 0) {
      const endK = db < -45 ? k + 1 : k;
      if ((endK - start) * stepS >= 1) quiet.push({ fromS: start * stepS, toS: endK * stepS });
      start = -1;
    }
  });
  return { stepS, rmsDb, quiet };
}

function packMarkdown(i: PackInput, frames: Frame[], audio: AudioLevels, meta: VideoMeta): string {
  const t = i.timeline;
  const L: string[] = [];
  L.push(`# Review pack: ${i.project.title}`, "");
  const dims = meta.width && meta.height ? `, ${meta.width}x${meta.height}` : "";
  L.push(`Project ${i.project.id}, brand ${i.project.brand}, ${i.project.format}, language ${i.project.language ?? "en"}. Review round ${i.round} of ${i.maxRounds}. Video ${(meta.durationMs / 1000).toFixed(1)} s${dims}.`, "");
  L.push("You are the judge. You did not make this video. Score it against the rubric using only what is in this pack: look at every frame (open the image files), the contact sheet and the waveform. Be specific and give times. Submit with the `review_submit` tool.", "");

  L.push("## Hard checks", "");
  if (i.checks) for (const r of i.checks.results) L.push(`- ${r.pass ? "pass" : r.severity === "block" ? "FAIL" : "warn"} ${r.id}: ${r.message}`);
  else L.push("- (no checks.json; render first)");
  L.push("");

  L.push(`## Rubric ${i.rubric.name} v${i.rubric.version} (pass at ${i.rubric.passScore} weighted)`, "");
  for (const c of i.rubric.criteria) {
    L.push(`### ${c.id}: ${c.title} (weight ${c.weight}${c.minScore ? `, must reach ${c.minScore}` : ""})`, "", c.question, "");
    for (const k of [1, 3, 5] as const) L.push(`- ${k}: ${c.anchors[k]}`);
    L.push("");
  }

  L.push("## Frames", "", "`contact-sheet.jpg` shows one frame per second. Single frames (open each):", "");
  for (const f of frames) L.push(f.shows ? `- ${f.atS.toFixed(1)} s \`${f.file}\`: ${f.shows}` : `- ${f.atS.toFixed(1)} s \`${f.file}\``);
  L.push("");

  L.push("## What is said (timed)", "");
  if (t) {
    for (const line of captionLines(t)) L.push(`- ${line}`);
  } else {
    L.push(i.scriptText ? "- (no timed transcript; see Script below)" : "- (no timed transcript)");
  }
  L.push("");

  L.push("## Audio", "", `\`waveform.png\` shows the whole mix. RMS level every ${audio.stepS} s (dB):`, "");
  if (audio.rmsDb.length) {
    L.push("```", chunk(audio.rmsDb.map((d) => d.toFixed(0).padStart(4)), 16).map((row, k) => `${(k * 16 * audio.stepS).toFixed(0).padStart(3)} s ${row.join("")}`).join("\n"), "```");
    L.push(audio.quiet.length ? `Quiet stretches (under -45 dB for 1 s or more): ${audio.quiet.map((q) => `${q.fromS}-${q.toS} s`).join(", ")}` : "No quiet stretches of 1 s or more.", "");
  } else {
    L.push("(no audio track measured)", "");
  }

  L.push("## Edit (timeline)", "");
  if (t) {
    L.push(`- Style ${t.style.name}; captions ${t.style.fontFamily} ${t.style.captionSizePx}px at ${Math.round(t.style.captionY * 100)}% height; video fit ${t.style.videoFit}.`);
    L.push(`- ${t.video.length} video clips: ${t.video.map((c) => `${(c.atMs / 1000).toFixed(1)}s ${path.basename(c.src)}`).join(", ")}`);
    L.push(`- Music: ${t.music.map((m) => `${m.assetId ?? path.basename(m.src)} at volume ${m.volume}${m.duck ? ", ducked under speech" : ""}`).join("; ") || "none"}`);
    L.push(`- SFX: ${t.sfx.length ? t.sfx.map((s) => `${(s.atMs / 1000).toFixed(1)}s`).join(", ") : "none"}`);
    L.push(`- Overlays: ${t.overlays.map((o) => `"${o.text}" ${(o.atMs / 1000).toFixed(1)}-${((o.atMs + o.durationMs) / 1000).toFixed(1)} s`).join("; ") || "none"}`, "");
  } else {
    L.push("No studio timeline: this preview was rendered outside the studio (see renders/preview.source.json).", "");
  }

  if (i.scriptText) L.push("## Script", "", "```markdown", i.scriptText.trim(), "```", "");

  L.push("## References", "");
  if (!i.references.length) L.push("No rated references match yet (the person has to give a reference a rating and a why before the judge uses it). Judge on the rubric alone and say so.", "");
  for (const r of i.references) {
    L.push(`### ${r.id}: ${r.title}`, "", `Rating ${r.rating ?? "?"}/5. Why it's good: ${r.why ?? "?"}${r.copy ? ` Copy: ${r.copy}` : ""}${r.avoid ? ` Avoid: ${r.avoid}` : ""}`);
    if (r.stills.length) L.push(`Stills: ${r.stills.map((s) => `\`${s}\``).join(", ")}`);
    L.push("");
  }

  L.push("## The person's past A/B picks", "");
  if (!i.picks.length) L.push("None yet.");
  for (const p of i.picks) L.push(`- ${p.topic}: chose "${p.chosen}" over ${p.rejected.map((r) => `"${r}"`).join(", ")}${p.reason ? ` because ${p.reason}` : ""}`);
  L.push("");

  L.push("## Lessons for this brand", "", i.lessons?.trim() || "None yet.", "");

  if (i.previous.length) {
    L.push("## Earlier rounds (check that these fixes were made)", "");
    for (const r of i.previous) {
      L.push(`- Round ${r.round}: ${r.verdict}, ${r.weighted}. ${r.summary}`);
      for (const f of r.fixes) L.push(`  - [${f.stage}] ${f.fix}`);
    }
    L.push("");
  }

  L.push("## How to submit", "");
  L.push("Call `review_submit` with: one score (1-5, a whole number) per criterion id, each with evidence (`atS` and a note); a comparison per reference you used; fixes (priority 1 = must, stage `assemble` for edit changes, `script` for wording, `record` for footage or voice the person must redo); a verdict (`pass`, `revise`, `ask_person`); and a two-sentence summary. The studio computes the weighted score; a `pass` that misses the pass mark, a must-pass criterion or a hard check becomes `revise`.", "");
  return L.join("\n");
}

function captionLines(t: Timeline): string[] {
  const out: string[] = [];
  let cur: { start: number; end: number; text: string } | undefined;
  for (const w of t.captions) {
    if (cur && w.startMs - cur.end < 500 && cur.text.length < 70) {
      cur.text += w.text;
      cur.end = w.endMs;
    } else {
      if (cur) out.push(`${(cur.start / 1000).toFixed(1)}-${(cur.end / 1000).toFixed(1)} s: ${cur.text.trim()}`);
      cur = { start: w.startMs, end: w.endMs, text: w.text };
    }
  }
  if (cur) out.push(`${(cur.start / 1000).toFixed(1)}-${(cur.end / 1000).toFixed(1)} s: ${cur.text.trim()}`);
  return out.length ? out : ["(no speech)"];
}

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let k = 0; k < xs.length; k += n) out.push(xs.slice(k, k + n));
  return out;
}

/** Up to 3 rated references closest to a brand/format/style: brand fit, format and style facets. */
export async function closestReferences(
  library: Library,
  libraryDir: string,
  p: { brand: string; format: string; style?: string },
): Promise<PackReference[]> {
  const hits = library.search({ kind: "reference", limit: 500 });
  const fit = `brand-${p.brand.toLowerCase()}`;
  const scored: { score: number; ref: PackReference }[] = [];
  for (const h of hits) {
    const a = await library.get(h.id);
    const v = (a?.data as any)?.verdict;
    if (!a || !v?.rating || !v?.why) continue;
    const f = a.facets ?? {};
    let score = v.rating;
    if (f.fit?.includes(fit)) score += 3;
    else if (f.fit?.includes("either")) score += 1;
    if (p.format === "short" && (a.data as any)?.measured?.aspect === "9:16") score += 1;
    if (p.style && f.style?.some((x: string) => x.endsWith(p.style!))) score += 2;
    if (p.brand === "EMG" && f.topic?.some((x: string) => x === "game-dev" || x === "indie-game-ad")) score += 2;
    const media: string[] = (a.data as any)?.media ?? [];
    scored.push({
      score,
      ref: {
        id: a.id,
        title: a.title,
        rating: v.rating,
        why: v.why,
        copy: v.copy,
        avoid: v.avoid,
        stills: media.map((m) => path.join(libraryDir, m)),
        facets: f,
      },
    });
  }
  return scored.sort((x, y) => y.score - x.score).slice(0, 3).map((x) => x.ref);
}
