import type { Asset, Probe } from "../library/types.js";
import type { FormatProfile } from "../styles/styles.js";
import type { Timeline } from "../timeline/types.js";

export interface CheckResult {
  id: string;
  pass: boolean;
  /** "block" stops the pipeline; "warn" is reported to the judge and the person. */
  severity: "block" | "warn";
  message: string;
}

/**
 * Hard checks (spec 5.1, layer 1): code, no AI. Timeline checks run before rendering;
 * output checks run on the rendered file.
 */
export function checkTimeline(t: Timeline, f: FormatProfile, assets: Map<string, Asset | undefined>): CheckResult[] {
  const out: CheckResult[] = [];
  const add = (id: string, pass: boolean, severity: CheckResult["severity"], message: string) =>
    out.push({ id, pass, severity, message });

  add("length", t.durationMs <= f.maxMs, "block",
    `length ${(t.durationMs / 1000).toFixed(1)} s (limit ${f.maxMs / 1000} s)`);
  if (t.durationMs > f.targetMs) {
    add("length-target", false, "warn", `longer than the ${f.targetMs / 1000} s target for ${f.name}`);
  }
  if (f.minMs && t.durationMs < f.minMs) {
    add("length-min", false, "warn", `shorter than the ${f.minMs / 1000} s minimum for ${f.name}`);
  }

  const capTop = f.safe.top, capBottom = 1 - f.safe.bottom;
  add("caption-safe-zone", t.style.captionY >= capTop && t.style.captionY <= capBottom, "block",
    `captions centred at ${(t.style.captionY * 100).toFixed(0)}% of height; safe band ${(capTop * 100).toFixed(0)}-${(capBottom * 100).toFixed(0)}%`);

  if (f.hookTextWithinMs > 0) {
    const firstText = Math.min(
      ...t.overlays.map((o) => o.atMs),
      ...t.captions.slice(0, 1).map((c) => c.startMs),
      Infinity,
    );
    add("hook-text", firstText <= f.hookTextWithinMs, "block",
      firstText === Infinity ? "no on-screen text at all" : `first on-screen text at ${(firstText / 1000).toFixed(2)} s (needs ≤ ${f.hookTextWithinMs / 1000} s)`);
  }

  const gaps = coverageGaps(t);
  add("no-black-frames", gaps.length === 0, "block",
    gaps.length ? `no video at ${gaps.map((g) => `${(g.startMs / 1000).toFixed(1)}-${(g.endMs / 1000).toFixed(1)} s`).join(", ")}` : "video covers the whole timeline");

  const used = [...t.music, ...t.sfx, ...t.video].map((x) => x.assetId).filter((x): x is string => !!x);
  const bad = [...new Set(used)].filter((id) => {
    const s = assets.get(id)?.license.status;
    return s !== "ok" && s !== "attribution";
  });
  add("licences", bad.length === 0, "block",
    bad.length ? `assets without a publishable licence: ${bad.join(", ")}` : `${new Set(used).size} library assets, all licensed`);

  const attributions = [...new Set(used)].map((id) => assets.get(id)).filter((a) => a?.license.status === "attribution");
  if (attributions.length) {
    add("attribution", false, "warn", `credit needed in the description: ${attributions.map((a) => a!.license.attribution ?? a!.title).join("; ")}`);
  }
  return out;
}

export function checkOutput(p: Probe, f: FormatProfile, quality: "preview" | "final"): CheckResult[] {
  const out: CheckResult[] = [];
  const add = (id: string, pass: boolean, severity: CheckResult["severity"], message: string) =>
    out.push({ id, pass, severity, message });
  if (p.loudnessLufs === undefined) {
    add("loudness", false, "block", "no audio measured");
  } else {
    add("loudness", Math.abs(p.loudnessLufs - f.loudnessLufs) <= f.loudnessToleranceLu, "block",
      `${p.loudnessLufs} LUFS (target ${f.loudnessLufs} ± ${f.loudnessToleranceLu})`);
  }
  if (p.truePeakDb !== undefined) {
    add("true-peak", p.truePeakDb <= f.truePeakDb + 0.5, "block", `true peak ${p.truePeakDb} dBTP (limit ${f.truePeakDb})`);
  }
  if (quality === "final") {
    add("resolution", p.width === f.width && p.height === f.height, "block",
      `${p.width}x${p.height} (expected ${f.width}x${f.height})`);
  }
  if (p.durationMs !== undefined) {
    add("output-length", p.durationMs <= f.maxMs + 500, "block", `rendered ${(p.durationMs / 1000).toFixed(1)} s`);
  }
  return out;
}

function coverageGaps(t: Timeline): { startMs: number; endMs: number }[] {
  const clips = [...t.video].sort((a, b) => a.atMs - b.atMs);
  const gaps: { startMs: number; endMs: number }[] = [];
  let cursor = 0;
  for (const c of clips) {
    if (c.atMs - cursor > 100) gaps.push({ startMs: cursor, endMs: c.atMs });
    cursor = Math.max(cursor, c.atMs + c.durationMs);
  }
  if (t.durationMs - cursor > 100) gaps.push({ startMs: cursor, endMs: t.durationMs });
  return gaps;
}

export function blocking(results: CheckResult[]): CheckResult[] {
  return results.filter((r) => !r.pass && r.severity === "block");
}
