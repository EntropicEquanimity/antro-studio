import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assColor, assTime, buildAss } from "../src/render/ass.js";
import { pageCaptions } from "../src/render/captions.js";
import { FfmpegRenderer, musicEnvelope } from "../src/render/ffmpeg-renderer.js";
import { pickFace } from "../src/render/fonts.js";
import { parseWhisperJson } from "../src/transcribe/whisper-install.js";
import type { CaptionWord, Timeline } from "../src/timeline/types.js";

const word = (text: string, startMs: number, endMs = startMs + 200): CaptionWord => ({ text, startMs, endMs, confidence: null });
const style = { name: "t", fontFamily: "Montserrat", fontWeight: 800, captionSizePx: 80, captionColor: "#fff", captionHighlight: "#ffcc00", captionStroke: "#000", captionY: 0.7, captionPageMs: 600, captionUppercase: true, videoFit: "blur-fill" as const, background: "#000", musicVolume: 0.4, musicDuckVolume: 0.1, titleSizePx: 96 };
const timeline = (over: Partial<Timeline> = {}): Timeline => ({
  version: 1, project: "p", format: "short", width: 360, height: 640, fps: 30, durationMs: 2000, style,
  video: [], voice: [], music: [], sfx: [], captions: [word("Hello", 100), word(" brave", 400), word(" new", 800), word(" world", 1200)], overlays: [{ kind: "title", text: "Hi", atMs: 0, durationMs: 1000 }], ...over,
});

test("captions break into pages at spaces once a page is old enough", () => {
  const pages = pageCaptions(timeline().captions, 600, false);
  assert.deepEqual(pages.map((p) => p.tokens.map((t) => t.text.trim())), [["Hello", "brave"], ["new", "world"]]);
  assert.equal(pages[0].endMs, 800, "a page ends when the next one starts");
  assert.equal(pages[1].endMs, 1400 + 400, "the last page holds briefly");
  const zh = pageCaptions([word("今", 0), word("天", 300), word("好", 700)], 600, true);
  assert.equal(zh.length, 2);
});

test("ASS file: colours, times, highlight and fonts", () => {
  assert.equal(assColor("#ffcc00"), "&H0000CCFF");
  assert.equal(assColor("#fff"), "&H00FFFFFF");
  assert.equal(assTime(61230), "0:01:01.23");
  const ass = buildAss(timeline(), 360, 640, 1);
  assert.match(ass, /PlayResX: 360/);
  assert.match(ass, /Style: Caption,Montserrat ExtraBold,/);
  assert.match(ass, /\{\\1c&H0000CCFF\}HELLO/, "spoken word is highlighted");
  assert.match(ass, /Dialogue: 1,0:00:00.00,0:00:01.00,Title/);
  assert.equal(pickFace("Anton", 900).assName, "Anton");
  assert.equal(pickFace("Comic Sans", 400).assName, "Comic Sans");
});

test("music envelope applies volume, fades and ducking", () => {
  const t = timeline({ captions: [word("hi", 1000, 1500)] });
  const clip = { src: "library/m.mp3", atMs: 0, durationMs: 2000, trimStartMs: 0, volume: 0.4, loop: false, fadeInMs: 500, fadeOutMs: 0, duck: true };
  const env = musicEnvelope(clip, t);
  const at = (ms: number) => env.readFloatLE(Math.round((ms / 1000) * 4000) * 4);
  assert.ok(Math.abs(at(0)) < 0.01, "starts silent");
  assert.ok(Math.abs(at(300) - 0.4 * 0.6 * 1) < 0.2, "fading in and not yet ducked");
  assert.ok(Math.abs(at(1200) - 0.1) < 0.001, "ducked under speech");
  assert.ok(Math.abs(at(1900) - 0.4) < 0.001, "back to full");
});

test("whisper json becomes words", () => {
  const w = parseWhisperJson({ transcription: [{ text: " hi", offsets: { from: 0, to: 300 }, tokens: [{ text: " hi", p: 0.9 }, { text: "[_TT_5]", p: 0.1 }] }, { text: " ", offsets: { from: 300, to: 400 } }] });
  assert.deepEqual(w, [{ text: " hi", startMs: 0, endMs: 300, confidence: 0.9 }]);
});

test("media paths cannot leave their mount", () => {
  const r = new FfmpegRenderer({ mounts: { library: "/lib" }, ffmpeg: "ffmpeg", loudnessLufs: -14, truePeakDb: -1.5 });
  assert.equal(r.resolve("library/a/b.mp3"), path.resolve("/lib/a/b.mp3"));
  assert.throws(() => r.resolve("library/../etc/passwd"));
  assert.throws(() => r.resolve("other/x"));
});

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("renders a real video with picture, captions and sound", { skip: !hasFfmpeg }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-r-"));
  mkdirSync(path.join(dir, "projects"), { recursive: true });
  const ff = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
  ff("-f", "lavfi", "-i", "testsrc=s=640x360:d=3:r=30", "-pix_fmt", "yuv420p", path.join(dir, "projects", "clip.mp4"));
  ff("-f", "lavfi", "-i", "sine=f=220:d=3", path.join(dir, "projects", "voice.wav"));
  ff("-f", "lavfi", "-i", "sine=f=440:d=1", path.join(dir, "projects", "music.wav"));
  const t = timeline({
    video: [{ src: "projects/clip.mp4", atMs: 0, durationMs: 2000, trimStartMs: 500 }],
    voice: [{ src: "projects/voice.wav", atMs: 0, durationMs: 2000, trimStartMs: 0, volume: 1 }],
    music: [{ src: "projects/music.wav", atMs: 0, durationMs: 2000, trimStartMs: 0, volume: 0.3, loop: true, fadeInMs: 100, fadeOutMs: 200, duck: true }],
    sfx: [{ src: "projects/music.wav", atMs: 1000, volume: 0.5 }],
  });
  const out = path.join(dir, "out", "preview.mp4");
  const r = new FfmpegRenderer({ mounts: { projects: path.join(dir, "projects") }, ffmpeg: "ffmpeg", loudnessLufs: -14, truePeakDb: -1.5 });
  const seen: number[] = [];
  await r.render(t, { quality: "preview", outFile: out, onProgress: (f) => seen.push(f) });
  assert.ok(existsSync(out));
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", out]).toString());
  const v = probe.streams.find((s: any) => s.codec_type === "video");
  assert.deepEqual([v.width, v.height], [180, 320]);
  assert.ok(probe.streams.some((s: any) => s.codec_type === "audio"));
  assert.ok(Math.abs(Number(probe.format.duration) - 2) < 0.2);
  assert.ok(seen.length > 0);
});
