import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface Range {
  startMs: number;
  endMs: number;
}

/** Silent stretches of an audio file, from ffmpeg's silencedetect filter. */
export async function detectSilences(
  ffmpeg: string,
  file: string,
  opts: { minSilenceMs: number; noiseDb?: number },
): Promise<Range[]> {
  const { stderr } = await run(ffmpeg, [
    "-hide_banner", "-nostats", "-i", file,
    "-af", `silencedetect=noise=${opts.noiseDb ?? -35}dB:d=${opts.minSilenceMs / 1000}`,
    "-f", "null", "-",
  ], { maxBuffer: 64 * 1024 * 1024 });
  return parseSilences(stderr);
}

export function parseSilences(stderr: string): Range[] {
  const out: Range[] = [];
  let start: number | undefined;
  for (const line of stderr.split(/\r?\n/)) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]) * 1000);
    const e = line.match(/silence_end:\s*([\d.]+)/);
    if (e && start !== undefined) {
      out.push({ startMs: Math.round(start), endMs: Math.round(Number(e[1]) * 1000) });
      start = undefined;
    }
  }
  return out;
}

/**
 * The parts of [0, totalMs] to keep: everything except the silences, with `padMs` of room
 * left around speech so words are not clipped. Ranges shorter than minKeepMs are dropped
 * (clicks and breaths).
 */
export function keepRanges(totalMs: number, silences: Range[], padMs: number, minKeepMs = 150): Range[] {
  const keep: Range[] = [];
  let cursor = 0;
  for (const s of [...silences].sort((a, b) => a.startMs - b.startMs)) {
    const end = Math.min(totalMs, s.startMs + padMs);
    if (end - cursor >= minKeepMs) keep.push({ startMs: cursor, endMs: end });
    cursor = Math.max(cursor, s.endMs - padMs);
  }
  if (totalMs - cursor >= minKeepMs) keep.push({ startMs: cursor, endMs: totalMs });
  // Padding can make neighbours overlap; merge them.
  const merged: Range[] = [];
  for (const r of keep) {
    const last = merged.at(-1);
    if (last && r.startMs <= last.endMs) last.endMs = Math.max(last.endMs, r.endMs);
    else merged.push({ ...r });
  }
  return merged;
}

/** Map a time in the source to the output timeline after cutting, or undefined if it was cut. */
export function mapThroughCuts(ms: number, keep: Range[]): number | undefined {
  let offset = 0;
  for (const r of keep) {
    if (ms < r.startMs) return undefined;
    if (ms <= r.endMs) return offset + (ms - r.startMs);
    offset += r.endMs - r.startMs;
  }
  return undefined;
}

export function totalKept(keep: Range[]): number {
  return keep.reduce((n, r) => n + (r.endMs - r.startMs), 0);
}
