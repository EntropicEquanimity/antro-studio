import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assemble, coverWithCaptures, spread } from "../src/assemble/assemble.js";
import { checkOutput, checkTimeline, blocking } from "../src/checks/checks.js";
import { keepRanges, mapThroughCuts, parseSilences, totalKept } from "../src/media/silence.js";
import { loadFormat, loadStyle } from "../src/styles/styles.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lib = path.join(repo, "library");

test("parseSilences reads ffmpeg silencedetect output", () => {
  const r = parseSilences("[silencedetect @ 0x1] silence_start: 2.01\n[silencedetect @ 0x1] silence_end: 3.2 | silence_duration: 1.19\nsilence_start: 5.5\nsilence_end: 7.0 | x");
  assert.deepEqual(r, [{ startMs: 2010, endMs: 3200 }, { startMs: 5500, endMs: 7000 }]);
});

test("keepRanges removes silences with padding and maps times through cuts", () => {
  const keep = keepRanges(9000, [{ startMs: 2000, endMs: 3200 }, { startMs: 5500, endMs: 7000 }], 100);
  assert.deepEqual(keep, [{ startMs: 0, endMs: 2100 }, { startMs: 3100, endMs: 5600 }, { startMs: 6900, endMs: 9000 }]);
  assert.equal(totalKept(keep), 2100 + 2500 + 2100);
  assert.equal(mapThroughCuts(500, keep), 500);
  assert.equal(mapThroughCuts(3300, keep), 2100 + 200);
  assert.equal(mapThroughCuts(2500, keep), undefined, "inside a cut silence");
});

test("captures cover the timeline in clips no longer than maxClipMs, alternating files", () => {
  const clips = coverWithCaptures([{ src: "a", durationMs: 8000 }, { src: "b", durationMs: 6000 }], 10000, 3000);
  assert.equal(clips.reduce((n, c) => n + c.durationMs, 0), 10000);
  assert.ok(clips.every((c) => c.durationMs <= 3000));
  assert.deepEqual(clips.map((c) => c.src).slice(0, 3), ["a", "b", "a"]);
  assert.ok(clips.every((c) => c.trimStartMs + c.durationMs <= (c.src === "a" ? 8000 : 6000)));
  assert.deepEqual(spread([1, 2, 3, 4, 5, 6, 7, 8], 2), [3, 7]);
});

function sample() {
  const format = loadFormat(lib, "short");
  const style = loadStyle(lib, "devlog-punchy");
  return assemble({
    project: "p_x",
    format,
    style,
    voice: { src: "projects/p_x/media/raw/voice.wav", durationMs: 9000 },
    captures: [{ src: "projects/p_x/media/raw/capture-01.mp4", durationMs: 8000 }],
    words: [
      { text: "Today", startMs: 100, endMs: 500, confidence: 1 },
      { text: " um", startMs: 2500, endMs: 2700, confidence: 1 }, // inside a silence: dropped
      { text: " jumps", startMs: 3400, endMs: 3900, confidence: 1 },
    ],
    silences: [{ startMs: 2000, endMs: 3200 }],
    music: { id: "mus_1", src: "library/music/a.mp3", durationMs: 4000 },
    sfx: [{ id: "sfx_1", src: "library/sfx/w.wav" }],
    title: "Wall jumps",
  });
}

test("assemble builds a timeline from voice, captures, words, music and sfx", () => {
  const t = sample();
  assert.equal(t.width, 1080);
  assert.equal(t.voice.length, 2);
  assert.deepEqual(t.captions.map((c) => c.text), ["Today", " jumps"]);
  assert.equal(t.captions[1].startMs, 2120 + (3400 - 3080));
  assert.equal(t.music[0].loop, true, "short track loops under a longer video");
  assert.ok(t.sfx.length >= 1 && t.sfx.every((s) => s.assetId === "sfx_1"));
  assert.equal(t.overlays[0].text, "Wall jumps");
  assert.equal(t.style.captionSizePx, 88);
});

test("hard checks pass a good timeline and block unlicensed assets and gaps", () => {
  const f = loadFormat(lib, "short");
  const t = sample();
  const ok = new Map<string, any>([["mus_1", { license: { status: "ok" } }], ["sfx_1", { license: { status: "ok" } }]]);
  assert.deepEqual(blocking(checkTimeline(t, f, ok)), []);

  const unlicensed = new Map<string, any>([["mus_1", { license: { status: "unknown" } }], ["sfx_1", { license: { status: "ok" } }]]);
  assert.deepEqual(blocking(checkTimeline(t, f, unlicensed)).map((r) => r.id), ["licences"]);

  const gappy = { ...t, video: t.video.slice(0, 1) };
  assert.ok(blocking(checkTimeline(gappy, f, ok)).some((r) => r.id === "no-black-frames"));

  const loud = checkOutput({ loudnessLufs: -9, truePeakDb: 0, width: 540, height: 960, durationMs: 7000 }, f, "final");
  assert.deepEqual(blocking(loud).map((r) => r.id).sort(), ["loudness", "resolution", "true-peak"]);
});

test("scratchTiming gives every line a duration from the speaking rate", async () => {
  const { scratchTiming } = await import("../src/production/rough.js");
  const s = scratchTiming(["One two three four five six seven eight.", "Short."], "en");
  assert.equal(s.lines.length, 2);
  assert.ok(s.lines[0].endMs - s.lines[0].startMs >= 2900, "8 words at 2.7 words/s");
  assert.equal(s.lines[1].endMs - s.lines[1].startMs, 1200, "short lines get the minimum");
  assert.ok(s.lines[1].startMs > s.lines[0].endMs, "a gap between lines");
  assert.equal(s.words.length, 9);
  assert.ok(s.words.every((w) => w.endMs > w.startMs && w.text.startsWith(" ")));
  assert.equal(s.totalMs, s.lines[1].endMs);
  const zh = scratchTiming(["你好世界今天很好"], "zh-Hant");
  assert.equal(zh.words.length, 4, "pairs of characters");
  assert.equal(scratchTiming([], "en").totalMs, 0);
});

test("long videos under the format's minimum length get a length-min warning", async () => {
  const { checkScript, parseScript } = await import("../src/script/script.js");
  const long = loadFormat(lib, "long");
  assert.equal(long.minMs, 1_800_000, "long form is at least 30 minutes");
  const ok = new Map<string, any>([["mus_1", { license: { status: "ok" } }], ["sfx_1", { license: { status: "ok" } }]]);
  const t = sample();
  const min = checkTimeline(t, long, ok).find((r) => r.id === "length-min");
  assert.equal(min?.severity, "warn");
  assert.equal(min?.pass, false);
  assert.equal(checkTimeline({ ...t, durationMs: 1_900_000 }, long, ok).some((r) => r.id === "length-min"), false);
  const shortFormat = loadFormat(lib, "short");
  assert.equal(checkTimeline(t, shortFormat, ok).some((r) => r.id === "length-min"), false, "no minimum, no warning");

  const s = parseScript("---\nhook: x\n---\n## A\nVO: a few words only");
  assert.equal(checkScript(s, long).find((r) => r.id === "length-min")?.severity, "warn");
  assert.equal(checkScript(s, shortFormat).some((r) => r.id === "length-min"), false);
});
