// The person's voiceover as takes: one or more recordings per script line, one picked per line,
// silence trimmed at both ends, then joined into the project's voice file.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Script } from "../script/script.js";

const run = promisify(execFile);

export interface VoiceLine {
  /** 1-based position among the script's VO lines. 0 is "the whole script in one go". */
  n: number;
  beat: string;
  text: string;
}

export interface Take {
  k: number;
  durationMs: number;
  /** Loudness of the take, dB (0 is the loudest a file can be). */
  meanDb: number | null;
  peakDb: number | null;
  /** A plain-words problem the person should know about, if any. */
  warn?: string;
}

export interface LineState extends VoiceLine {
  takes: Take[];
  picked?: number;
  /** The script line was edited after this was recorded. */
  changed?: boolean;
}

export interface VoiceState {
  lines: LineState[];
  /** The whole-script recording (line 0), if any. */
  whole: LineState;
  /** Seconds the joined voice would run. */
  totalMs: number;
  /** What "Use these takes" would do. */
  source: "whole" | "lines" | "none";
}

interface Saved {
  lines: Record<string, { text: string; picked?: number; next: number; takes: Take[] }>;
}

export const GAP_MS = 250;

/** The VO lines of a script in reading order. */
export function voiceLines(s: Script): VoiceLine[] {
  const out: VoiceLine[] = [];
  for (const b of s.beats) for (const text of b.vo) out.push({ n: out.length + 1, beat: b.title, text });
  return out;
}

const wavMs = (bytes: number) => Math.max(0, Math.round(((bytes - 44) / 96000) * 1000)); // 48 kHz, mono, 16 bit

export function takeWarning(t: { durationMs: number; meanDb: number | null; peakDb: number | null }): string | undefined {
  if (t.durationMs >= 300 && (t.peakDb === null || t.peakDb < -70)) return "Nothing was heard in this take. The wrong microphone may be selected or it may be muted.";
  if (t.durationMs < 300) return "This take is almost empty. Did the microphone pick you up?";
  if (t.peakDb !== null && t.peakDb > -1) return "This take is too loud and may sound distorted. Move back from the microphone and record it again.";
  if (t.meanDb !== null && t.meanDb < -38) return "This take is very quiet. Move closer to the microphone or turn up its volume.";
  return undefined;
}

export class VoiceTakes {
  constructor(private readonly o: { ffmpeg: string; folder: (id: string) => string }) {}

  private dir(id: string) {
    return path.join(this.o.folder(id), "media", "takes");
  }
  private file(id: string, n: number, k: number) {
    return path.join(this.dir(id), String(n), `take-${k}.wav`);
  }
  /** Where a kept take's WAV lives. */
  takeFile(id: string, n: number, k: number): string {
    return this.file(id, n, k);
  }
  private async load(id: string): Promise<Saved> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.dir(id), "takes.json"), "utf8"));
    } catch {
      return { lines: {} };
    }
  }
  private async save(id: string, s: Saved) {
    await fs.mkdir(this.dir(id), { recursive: true });
    const f = path.join(this.dir(id), "takes.json");
    await fs.writeFile(`${f}.tmp`, JSON.stringify(s, null, 2), "utf8");
    await fs.rename(`${f}.tmp`, f);
  }

  async state(id: string, lines: VoiceLine[]): Promise<VoiceState> {
    const saved = await this.load(id);
    const make = (l: VoiceLine): LineState => {
      const r = saved.lines[String(l.n)];
      return { ...l, takes: r?.takes ?? [], picked: r?.picked, changed: r && l.n > 0 && r.text !== l.text ? true : undefined };
    };
    const whole = make({ n: 0, beat: "Whole script", text: lines.map((l) => l.text).join(" ") });
    const per = lines.map(make);
    const pickedMs = (l: LineState) => l.takes.find((t) => t.k === l.picked)?.durationMs ?? 0;
    const source = whole.picked ? "whole" : per.some((l) => l.picked) ? "lines" : "none";
    const totalMs = source === "whole" ? pickedMs(whole) : per.reduce((a, l) => a + (l.picked ? pickedMs(l) + GAP_MS : 0), 0);
    return { lines: per, whole, totalMs, source };
  }

  /** Cleans a recording (any format the browser made) into a trimmed mono WAV and keeps it as the line's newest, picked take. */
  async add(id: string, line: VoiceLine, input: string): Promise<Take> {
    if (!Number.isInteger(line.n) || line.n < 0 || line.n > 999) throw new Error("bad line number");
    const saved = await this.load(id);
    const rec = (saved.lines[String(line.n)] ??= { text: line.text, next: 1, takes: [] });
    const k = rec.next++;
    const out = this.file(id, line.n, k);
    await fs.mkdir(path.dirname(out), { recursive: true });
    const trim = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08";
    await run(this.o.ffmpeg, [
      "-v", "error", "-y", "-i", input, "-vn", "-af", `highpass=f=70,${trim},areverse,${trim},areverse`,
      "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", out,
    ]);
    const stats = await this.levels(out);
    const take: Take = { k, durationMs: wavMs((await fs.stat(out)).size), ...stats };
    take.warn = takeWarning(take);
    rec.takes.push(take);
    rec.text = line.text;
    rec.picked = k;
    await this.save(id, saved);
    return take;
  }

  private async levels(file: string): Promise<{ meanDb: number | null; peakDb: number | null }> {
    const { stderr } = await run(this.o.ffmpeg, ["-hide_banner", "-nostats", "-i", file, "-af", "volumedetect", "-f", "null", "-"]);
    const get = (key: string) => {
      const m = stderr.match(new RegExp(`${key}: (-?[\\d.]+) dB`));
      return m ? Number(m[1]) : null;
    };
    return { meanDb: get("mean_volume"), peakDb: get("max_volume") };
  }

  async pick(id: string, n: number, k: number): Promise<void> {
    const saved = await this.load(id);
    const rec = saved.lines[String(n)];
    if (!rec?.takes.some((t) => t.k === k)) throw new Error("no such take");
    rec.picked = k;
    await this.save(id, saved);
  }

  async discard(id: string, n: number, k: number): Promise<void> {
    const saved = await this.load(id);
    const rec = saved.lines[String(n)];
    if (!rec) return;
    rec.takes = rec.takes.filter((t) => t.k !== k);
    if (rec.picked === k) rec.picked = rec.takes.at(-1)?.k;
    await fs.rm(this.file(id, n, k), { force: true });
    await this.save(id, saved);
  }

  /** Joins the picked takes (the whole-script take if there is one, else one per line with a short breath between) into one WAV. */
  async build(id: string, lines: VoiceLine[], to: string): Promise<{ file: string; durationMs: number }> {
    const st = await this.state(id, lines);
    const picks: string[] = [];
    if (st.source === "whole") picks.push(this.file(id, 0, st.whole.picked!));
    else for (const l of st.lines) if (l.picked) picks.push(this.file(id, l.n, l.picked));
    if (!picks.length) throw new Error("no takes picked yet");
    for (const p of picks) if (!existsSync(p)) throw new Error("a picked take is missing; record it again");
    const gap = path.join(this.dir(id), "gap.wav");
    await run(this.o.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", String(GAP_MS / 1000), "-c:a", "pcm_s16le", gap]);
    const list = path.join(this.dir(id), "join.txt");
    const q = (p: string) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`;
    await fs.writeFile(list, picks.flatMap((p, i) => (i ? [q(gap), q(p)] : [q(p)])).join("\n"), "utf8");
    await run(this.o.ffmpeg, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", to]);
    await fs.rm(list, { force: true });
    return { file: to, durationMs: wavMs((await fs.stat(to)).size) };
  }
}
