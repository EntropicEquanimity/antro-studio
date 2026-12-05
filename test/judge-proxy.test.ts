import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { videoForJudge } from "../src/taste/judge-proxy.js";

const has = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("a video with no audio gets a silent track; one with audio, or an unreadable one, is left alone", { skip: !has }, async () => {
  const d = mkdtempSync(path.join(tmpdir(), "judge-proxy-"));
  const silent = path.join(d, "silent.mp4");
  const loud = path.join(d, "loud.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=1", "-pix_fmt", "yuv420p", silent]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64:d=1", "-f", "lavfi", "-i", "sine=d=1", "-shortest", "-pix_fmt", "yuv420p", loud]);
  assert.equal(await videoForJudge(loud, d), loud);
  const fixed = await videoForJudge(silent, d);
  assert.equal(fixed, path.join(d, "judge-with-audio.mp4"));
  const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", fixed]).toString();
  assert.match(streams, /audio/);
  const junk = path.join(d, "junk.mp4");
  writeFileSync(junk, "not a video");
  assert.equal(await videoForJudge(junk, d), junk);
});
