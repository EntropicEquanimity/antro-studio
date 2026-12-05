import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseScript } from "../src/script/script.js";
import { takeWarning, VoiceTakes, voiceLines } from "../src/voice/voice.js";

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("voice lines are the script's VO lines in order", () => {
  const s = parseScript("## Hook\nVO: One.\nSHOT: x\n## Body\nVO: Two.\nVO: Three.\n");
  assert.deepEqual(voiceLines(s).map((l) => [l.n, l.beat, l.text]), [[1, "Hook", "One."], [2, "Body", "Two."], [3, "Body", "Three."]]);
});

test("take warnings speak plainly", () => {
  assert.match(takeWarning({ durationMs: 100, meanDb: -20, peakDb: -5 })!, /almost empty/);
  assert.match(takeWarning({ durationMs: 2000, meanDb: -10, peakDb: 0 })!, /too loud/);
  assert.match(takeWarning({ durationMs: 2000, meanDb: -50, peakDb: -30 })!, /very quiet/);
  assert.equal(takeWarning({ durationMs: 2000, meanDb: -20, peakDb: -6 }), undefined);
});

test("takes are trimmed, picked, retaken and joined", { skip: !hasFfmpeg }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-voice-"));
  const ff = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
  // 1 s silence + 1 s tone + 1 s silence
  const src = path.join(dir, "in.wav");
  ff("-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-f", "lavfi", "-i", "sine=f=300:d=1", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-filter_complex", "[0]atrim=duration=1[a];[2]atrim=duration=1[c];[a][1][c]concat=n=3:v=0:a=1[o]", "-map", "[o]", src);
  const v = new VoiceTakes({ ffmpeg: "ffmpeg", folder: () => dir });
  const lines = voiceLines(parseScript("## A\nVO: One.\nVO: Two.\n"));
  assert.equal((await v.state("p", lines)).source, "none");

  const t1 = await v.add("p", lines[0], src);
  assert.ok(t1.durationMs > 900 && t1.durationMs < 1400, `trimmed to about 1 s, got ${t1.durationMs}`);
  const t2 = await v.add("p", lines[0], src);
  assert.equal(t2.k, 2);
  let st = await v.state("p", lines);
  assert.equal(st.lines[0].picked, 2, "the newest take is picked");
  await v.pick("p", 1, 1);
  await v.add("p", lines[1], src);
  st = await v.state("p", lines);
  assert.equal(st.source, "lines");
  assert.equal(st.lines[0].picked, 1);

  const out = path.join(dir, "voice.wav");
  const built = await v.build("p", lines, out);
  assert.ok(existsSync(out));
  assert.ok(Math.abs(built.durationMs - (t1.durationMs + t2.durationMs * 0 + (await v.state("p", lines)).lines[1].takes[0].durationMs + 250)) < 60);

  await v.discard("p", 1, 2);
  st = await v.state("p", lines);
  assert.equal(st.lines[0].takes.length, 1);

  const edited = voiceLines(parseScript("## A\nVO: One changed.\nVO: Two.\n"));
  assert.equal((await v.state("p", edited)).lines[0].changed, true);
  await assert.rejects(new VoiceTakes({ ffmpeg: "ffmpeg", folder: () => path.join(dir, "empty") }).build("q", lines, out), /no takes/);
});

test("an all-silent take is flagged as nothing heard", () => {
  assert.match(takeWarning({ durationMs: 2000, meanDb: null, peakDb: null })!, /Nothing was heard/);
});
