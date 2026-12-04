import "../src/cli/quiet.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { SqliteIndex } from "../src/library/index-sqlite.js";
import { Library } from "../src/library/library.js";
import { SidecarStore } from "../src/library/sidecar.js";
import { Taxonomy } from "../src/library/taxonomy.js";
import { FfmpegAnalyzer, keyTimes, parseShowinfoTimes, type Analyzer } from "../src/references/analyzer.js";
import { ManualDownloader } from "../src/references/downloader.js";
import { References } from "../src/references/references.js";
import { fixedClock } from "../src/util/clock.js";

const VOCAB = {
  tone: ["funny", "chaotic", "chill"],
  "hook.type": ["cold-open-deadpan", "anticipation"],
  fit: ["brand-a", "brand-b", "either"],
  style: "@style",
};

const fakeAnalyzer: Analyzer = {
  analyze: async (_v, out) => {
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, "contact-sheet.jpg"), "jpg");
    return { measured: { durationS: 10, cutTimesS: [2, 5], cuts: 2, avgShotS: 3.33, hasAudio: true }, stills: ["contact-sheet.jpg"] };
  },
};

function setup(analyzer: Analyzer = fakeAnalyzer) {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-ref-"));
  const root = path.join(dir, "library");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "taxonomy.yaml"), YAML.stringify(VOCAB));
  const lib = new Library(root, new SidecarStore(root), new SqliteIndex(":memory:"), { probe: async () => ({}) }, fixedClock("2026-12-04T13:00:00Z"));
  const refs = new References(lib, Taxonomy.load(path.join(root, "taxonomy.yaml")), analyzer, new ManualDownloader());
  return { dir, root, lib, refs };
}

function writeYaml(p: string, o: unknown) {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, YAML.stringify(o));
}

/** A breakdown folder like the ones agents write: references/, styles/, hooks/, media/. */
function breakdownDir(dir: string): string {
  const b = path.join(dir, "breakdowns");
  writeYaml(path.join(b, "references", "a.yaml"), { id: "ref_a_1", creator: "x", caption: "day 1", style: "sty_meme", hooks: ["hok_cold"], facets: { tone: ["funny", "chaotic"], "hook.type": "cold-open-deadpan", fit: "either" } });
  writeYaml(path.join(b, "references", "b.yaml"), { id: "ref_b", title: "Calm one", style: "sty_calm", facets: { tone: "chill", fit: "brand-b" } });
  writeYaml(path.join(b, "references", "c.yaml"), { id: "ref_c", title: "Meme two", style: "sty_meme", facets: { tone: "funny", fit: "brand-a", "hook.type": "anticipation" } });
  writeYaml(path.join(b, "styles", "meme.yaml"), { id: "sty_meme", title: "Meme-cut vlog", members: ["ref_a_1", "ref_c"], facets: { tone: ["funny"] } });
  writeYaml(path.join(b, "styles", "calm.yaml"), { id: "sty_calm", title: "Calm vlog", members: ["ref_b"] });
  writeYaml(path.join(b, "hooks", "cold.yaml"), { id: "hok_cold", title: "Deadpan cold open", examples: ["ref_a_1"], facets: { "hook.type": "cold-open-deadpan" } });
  mkdirSync(path.join(b, "media", "ref_a_1"), { recursive: true });
  writeFileSync(path.join(b, "media", "ref_a_1", "frame-1.png"), "png");
  return b;
}

test("import creates document assets, rewrites links and copies stills", async () => {
  const { dir, root, lib, refs } = setup();
  const r = await refs.importDir(breakdownDir(dir), "agent:test");
  assert.equal(r.added.length, 6);
  assert.deepEqual(r.violations, []);

  const a = await lib.get("ref_a-1");
  assert.ok(a, "ids are normalised (underscore becomes dash)");
  assert.equal(a.file, "references/a-1");
  assert.equal(a.addedBy, "agent:test");
  assert.deepEqual(a.facets?.style, ["sty_meme"], "group membership becomes a facet");
  assert.deepEqual((a.data as any).hooks, ["hok_cold"]);
  assert.deepEqual((a.data as any).media, ["references/a-1/frame-1.png"]);
  assert.ok(existsSync(path.join(root, "references", "a-1", "frame-1.png")));
  assert.ok(existsSync(path.join(root, "references", "a-1.meta.yaml")), "the sidecar is the whole asset");

  const style = await lib.get("sty_meme");
  assert.deepEqual((style!.data as any).members, ["ref_a-1", "ref_c"], "links follow the new ids");

  const again = await refs.importDir(breakdownDir(dir));
  assert.equal(again.updated.length, 6, "re-import updates in place");
  assert.equal((await lib.get("ref_a-1"))!.addedBy, "agent:test", "first author is kept");
});

test("facet filters: AND across facets, OR within one facet", async () => {
  const { dir, refs } = setup();
  await refs.importDir(breakdownDir(dir));
  assert.deepEqual(refs.list({ facets: { tone: ["funny"] } }).map((h) => h.id).sort(), ["ref_a-1", "ref_c"]);
  assert.deepEqual(refs.list({ facets: { tone: ["funny"], fit: ["brand-a"] } }).map((h) => h.id), ["ref_c"]);
  assert.deepEqual(refs.list({ facets: { fit: ["brand-a", "brand-b"] } }).map((h) => h.id).sort(), ["ref_b", "ref_c"]);
  assert.deepEqual(refs.list({ text: "deadpan" }).map((h) => h.id), ["ref_a-1"], "facet words are searchable as text");
});

test("group by a facet, most common first", async () => {
  const { dir, refs } = setup();
  await refs.importDir(breakdownDir(dir));
  const g = refs.groupBy("style");
  assert.deepEqual(g.map((x) => [x.value, x.count]), [["sty_meme", 2], ["sty_calm", 1]]);
  assert.deepEqual(g[0].ids, ["ref_a-1", "ref_c"]);
  assert.deepEqual(refs.groupBy("style", { facets: { fit: ["brand-b"] } }).map((x) => x.value), ["sty_calm"]);
});

test("vocabulary: unknown values and dangling style ids are reported, not kept", async () => {
  const { dir, refs } = setup();
  await refs.importDir(breakdownDir(dir));
  const bad = await refs.setFacets("ref_b", { tone: ["grumpy"] });
  assert.deepEqual(bad.violations, [{ facet: "tone", value: "grumpy", problem: "value not in vocabulary" }]);
  assert.deepEqual(bad.asset.facets?.tone, ["chill"], "unchanged");
  const missing = await refs.setFacets("ref_b", { style: ["sty_nope"] });
  assert.equal(missing.violations[0].problem, "no such library entry");
  const ok = await refs.setFacets("ref_b", { tone: ["Chill", "funny"] });
  assert.deepEqual(ok.asset.facets?.tone, ["chill", "funny"], "normalised to lower case");
  assert.deepEqual(await refs.check(), []);
});

test("verdict is confirmed only with a rating and a why", async () => {
  const { dir, refs } = setup();
  await refs.importDir(breakdownDir(dir));
  let a = await refs.setVerdict("ref_c", { rating: 4 });
  assert.equal((a.data as any).verdict.confirmed, false);
  a = await refs.setVerdict("ref_c", { why: "the edit is the joke" });
  assert.equal((a.data as any).verdict.confirmed, true);
  await assert.rejects(refs.setVerdict("ref_c", { rating: 9 }));
});

test("add measures a file, keeps stills and deletes the source by default", async () => {
  const { dir, lib, refs } = setup();
  const v = path.join(dir, "My Clip.mp4");
  writeFileSync(v, "video");
  const a = await refs.addFile(v, { url: "https://example.invalid/r/1", deleteSource: true });
  assert.equal(a.id, "ref_my-clip");
  assert.equal((a.data as any).measured.cuts, 2);
  assert.equal((a.data as any).deepDive.status, "measured");
  assert.deepEqual((a.data as any).media, ["references/my-clip/contact-sheet.jpg"]);
  assert.ok(!existsSync(v), "media is not kept");
  assert.equal(lib.search({ kind: "reference" }).length, 1);
});

test("the manual downloader explains what to do", async () => {
  await assert.rejects(new ManualDownloader().download("https://example.invalid/x"), /ref add <file> --url/);
});

test("keyTimes keeps the hook frames and spreads the rest", () => {
  assert.deepEqual(keyTimes(20, []), [0.3, 1.5, 5, 10, 15, 19.7]);
  assert.deepEqual(keyTimes(1, []), [0.3]);
  assert.deepEqual(parseShowinfoTimes("n:0 pts:1 pts_time:2.5 x\nn:1 pts_time:4.03333 y"), [2.5, 4.03]);
});

test("ffmpeg analyzer measures cuts, loudness and writes stills", { skip: !hasFfmpeg() }, async () => {
  const { dir } = setup();
  const v = path.join(dir, "cuts.mp4");
  // Three 2-second colour blocks = two hard cuts, with a tone.
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x568:d=2", "-f", "lavfi", "-i", "color=blue:s=320x568:d=2", "-f", "lavfi", "-i", "color=green:s=320x568:d=2",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-filter_complex", "[0][1][2]concat=n=3:v=1:a=0[v]", "-map", "[v]", "-map", "3", "-shortest", "-pix_fmt", "yuv420p", v]);
  const out = path.join(dir, "stills");
  const r = await new FfmpegAnalyzer().analyze(v, out);
  assert.equal(r.measured.cuts, 2);
  assert.ok(r.measured.aspect, "aspect is reported");
  assert.ok(r.measured.hasAudio && typeof r.measured.loudnessLufs === "number");
  assert.ok(r.stills.includes("contact-sheet.jpg"));
  for (const s of r.stills) assert.ok(existsSync(path.join(out, s)), s);
});

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("render style listing ignores style groups (library sidecars)", async () => {
  const { listStyles } = await import("../src/styles/styles.js");
  const { root } = setup();
  writeYaml(path.join(root, "styles", "devlog-punchy.yaml"), { name: "devlog-punchy" });
  writeYaml(path.join(root, "styles", "meme-cut-vlog.meta.yaml"), { id: "sty_meme-cut-vlog", kind: "style" });
  assert.deepEqual(listStyles(root), ["devlog-punchy"]);
});
