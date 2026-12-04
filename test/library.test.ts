import "../src/cli/quiet.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SqliteIndex } from "../src/library/index-sqlite.js";
import { Library } from "../src/library/library.js";
import { FfmpegProber, parseEbur128 } from "../src/library/probe.js";
import { SidecarStore } from "../src/library/sidecar.js";
import type { Prober } from "../src/library/types.js";
import { fixedClock } from "../src/util/clock.js";

const fakeProber: Prober = { probe: async () => ({ durationMs: 30_000 }) };

function setup(prober: Prober = fakeProber) {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-lib-"));
  const root = path.join(dir, "library");
  const src = path.join(dir, "incoming");
  const index = new SqliteIndex(path.join(root, ".index", "index.db"));
  const lib = new Library(root, new SidecarStore(root), index, prober, fixedClock("2026-12-04T13:00:00Z"));
  return { dir, root, src, lib, index };
}

function file(p: string, content: string) {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
}

test("add copies files in, writes sidecars, and is idempotent", async () => {
  const { root, src, lib } = setup();
  file(path.join(src, "Neon Drive.mp3"), "aaa");
  file(path.join(src, "sub", "Rain Loop.wav"), "bbb");
  file(path.join(src, "notes.txt"), "ignored");

  const res = await lib.add([src], { tags: ["synthwave"], mood: ["driving"], license: { status: "ok", type: "generated-by-owner", source: "google-flow" } });
  assert.deepEqual(res.map((r) => r.status), ["added", "added"]);
  const a = (res[0] as any).asset;
  assert.match(a.id, /^mus_[0-9a-f]{10}$/);
  assert.equal(a.file, "music/neon-drive.mp3");
  assert.equal(a.title, "Neon Drive");
  assert.equal(a.license.source, "google-flow");
  assert.ok(existsSync(path.join(root, "music", "neon-drive.mp3")));
  assert.ok(readFileSync(path.join(root, "music", "neon-drive.mp3.meta.yaml"), "utf8").includes("synthwave"));
  assert.ok(existsSync(path.join(src, "Neon Drive.mp3")), "copy, not move, by default");

  const again = await lib.add([src]);
  assert.deepEqual(again.map((r) => r.status), ["exists", "exists"]);
});

test("search filters by kind, tags, mood, text and licence, least used first", async () => {
  const { src, lib } = setup();
  file(path.join(src, "a.mp3"), "1");
  file(path.join(src, "b.mp3"), "2");
  file(path.join(src, "whoosh.wav"), "3");
  const [a, b] = (await lib.add([path.join(src, "a.mp3"), path.join(src, "b.mp3")], { tags: ["synth"], mood: ["tense"], license: { status: "ok" } })) as any[];
  await lib.add([path.join(src, "whoosh.wav")], { kind: "sfx", tags: ["whoosh"], description: "fast airy transition" });

  assert.equal(lib.search({ kind: "music" }).length, 2);
  assert.equal(lib.search({ kind: "sfx" }).length, 1);
  assert.equal(lib.search({ tags: ["synth"], mood: ["tense"] }).length, 2);
  assert.equal(lib.search({ text: "airy" })[0].kind, "sfx");
  assert.equal(lib.search({ text: "air" }).length, 1, "prefix match");
  assert.equal(lib.search({ publishable: true }).length, 2, "unknown licence is not publishable");

  await lib.recordUse(a.asset.id, "p_1", "A/youtube");
  const hits = lib.search({ kind: "music", account: "A/youtube" });
  assert.equal(hits[0].id, b.asset.id, "unused asset comes first");
  assert.equal(hits[1].useCount, 1);
});

test("reindex rebuilds the index from sidecar files, including hand edits", async () => {
  const { root, src, lib, index } = setup();
  file(path.join(src, "x.mp3"), "x");
  const [r] = (await lib.add([src])) as any[];
  const meta = path.join(root, "music", "x.mp3.meta.yaml");
  writeFileSync(meta, readFileSync(meta, "utf8").replace("tags: []", "tags:\n  - handmade"));
  index.close(); // Windows cannot delete an open database file
  rmSync(path.join(root, ".index"), { recursive: true, force: true });
  const fresh = new Library(root, new SidecarStore(root), new SqliteIndex(path.join(root, ".index", "index.db")), fakeProber, fixedClock("2026-12-04T13:00:00Z"));
  assert.equal(await fresh.reindex(), 1);
  assert.equal(fresh.search({ tags: ["handmade"] })[0].id, r.asset.id);
});

test("files dropped into the library by hand are registered in place", async () => {
  const { root, lib } = setup();
  file(path.join(root, "sfx", "pop.wav"), "pop");
  const [r] = (await lib.add([path.join(root, "sfx")], { kind: "sfx" })) as any[];
  assert.equal(r.status, "added");
  assert.equal(r.asset.file, "sfx/pop.wav");
});

test("unknown file types are skipped with a reason", async () => {
  const { src, lib } = setup();
  file(path.join(src, "thing.xyz"), "?");
  const [r] = await lib.add([path.join(src, "thing.xyz")]);
  assert.equal(r.status, "skipped");
});

test("parseEbur128 reads the summary block", () => {
  const out = parseEbur128(`[Parsed_ebur128_0 @ 0x1] t: 1 ...\n  Summary:\n\n  Integrated loudness:\n    I:         -14.2 LUFS\n    Threshold: -24.5 LUFS\n\n  True peak:\n    Peak:       -1.3 dBFS\n`);
  assert.deepEqual(out, { loudnessLufs: -14.2, truePeakDb: -1.3 });
});

test("ffmpeg prober measures a real file", { skip: !hasFfmpeg() }, async () => {
  const { dir } = setup();
  const wav = path.join(dir, "tone.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-ar", "48000", wav]);
  const p = await new FfmpegProber().probe(wav);
  assert.ok(Math.abs((p.durationMs ?? 0) - 3000) < 50);
  assert.equal(p.sampleRate, 48000);
  assert.ok(typeof p.loudnessLufs === "number" && p.loudnessLufs < 0);
});

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
