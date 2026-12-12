import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { frameTimes } from "../src/taste/pack.js";
import { loadRubric, settleReview, type JudgeInput } from "../src/taste/rubric.js";
import type { Timeline } from "../src/timeline/types.js";
import { fixedClock } from "../src/util/clock.js";

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const repo = path.resolve(import.meta.dirname, "..");
const lib = path.join(repo, "library");

function studio(iso = "2026-12-04T13:00:00Z") {
  const home = mkdtempSync(path.join(tmpdir(), "studio-s3-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  for (const d of ["formats", "styles", "rubrics"]) cpSync(path.join(lib, d), path.join(home, "library", d), { recursive: true });
  let now = Date.parse(iso);
  const clock = { now: () => new Date((now += 1000)) }; // every call one second later, so events order
  const cfg = loadConfig(home);
  // Review-loop tests exercise autonomous judge revisions without pausing at intermediate preview renders.
  cfg.brands.EMG.gates = { review: "pause" };
  return compose(cfg, clock);
}

function judged(score: number, verdict: JudgeInput["verdict"], over: Record<string, number> = {}): JudgeInput {
  const r = loadRubric(lib, "EMG", "short");
  return {
    scores: r.criteria.map((c) => ({ criterion: c.id, score: over[c.id] ?? score, evidence: [{ atS: 1, note: "seen" }] })),
    fixes: verdict === "pass" ? [] : [{ priority: 1, stage: "assemble", atS: 6, fix: "cut to capture-02 at 6 s" }],
    verdict,
    summary: "test",
  };
}

const TL: Timeline = {
  version: 1, project: "x", format: "short", width: 1080, height: 1920, fps: 30, durationMs: 4000,
  style: { name: "devlog-punchy", fontFamily: "Montserrat", fontWeight: 800, captionSizePx: 88, captionColor: "#fff", captionHighlight: "#ff0", captionStroke: "#000", captionY: 0.72, captionPageMs: 1100, captionUppercase: true, videoFit: "blur-fill", background: "#000", musicVolume: 0.35, musicDuckVolume: 0.12, titleSizePx: 96 },
  video: [{ src: "projects/x/media/raw/capture-01-a.mp4", atMs: 0, durationMs: 2000, trimStartMs: 0 }, { src: "projects/x/media/raw/capture-02-b.mp4", atMs: 2000, durationMs: 2000, trimStartMs: 500 }],
  voice: [], music: [], sfx: [],
  captions: [{ text: "Wall", startMs: 100, endMs: 400, confidence: 1 }, { text: " jumps", startMs: 450, endMs: 900, confidence: 1 }],
  overlays: [{ kind: "title", text: "I added wall jumps", atMs: 0, durationMs: 1600 }],
};

test("rubric v1 files load and weights make sense", () => {
  for (const b of ["EMG", "BLS"]) {
    const r = loadRubric(lib, b, "short");
    assert.equal(r.version, 1);
    assert.ok(r.criteria.length >= 8 && r.criteria.length <= 10);
    for (const c of r.criteria) assert.ok(c.weight > 0 && c.anchors[1] && c.anchors[3] && c.anchors[5], `${r.name}.${c.id}`);
    assert.ok(r.criteria.some((c) => c.id === "hook" && c.minScore === 3));
  }
});

test("settleReview: weighted score, must-pass, hard checks and rounds", () => {
  const r = loadRubric(lib, "EMG", "short");
  const o = { round: 1, maxRounds: 3, hardChecksPass: true, by: "agent:judge", at: "t" };
  const good = settleReview(judged(4, "pass"), r, o);
  assert.equal(good.verdict, "pass");
  assert.equal(good.weighted, 4);
  const fix = [{ priority: 1 as const, stage: "assemble" as const, fix: "stronger first frame" }];
  const weakHook = settleReview({ ...judged(4, "pass", { hook: 2 }), fixes: fix }, r, o);
  assert.equal(weakHook.verdict, "revise");
  assert.equal(weakHook.judgeVerdict, "pass");
  assert.deepEqual(weakHook.mustPassFailed, ["hook"]);
  assert.throws(() => settleReview(judged(4, "pass", { hook: 2 }), r, o), /needs at least one fix \(the scores don't allow a pass.*must-pass failed: hook/);
  assert.equal(settleReview({ ...judged(4, "pass"), fixes: fix }, r, { ...o, hardChecksPass: false }).verdict, "revise");
  assert.equal(settleReview({ ...judged(3, "pass"), fixes: fix }, r, o).verdict, "revise"); // 3.0 < 3.6
  assert.equal(settleReview(judged(2, "revise"), r, { ...o, round: 3 }).verdict, "ask_person");
  assert.throws(() => settleReview({ ...judged(4, "pass"), scores: judged(4, "pass").scores.slice(1) }, r, o), /missing score for hook/);
  assert.throws(() => settleReview(judged(6, "pass"), r, o), /1-5/);
});

async function atReview(s: ReturnType<typeof studio>) {
  const agent = new StudioApi(s, "agent:editor");
  const person = new StudioApi(s, "person");
  const { project } = await agent.projectNew({ title: "Wall jump", brand: "EMG", format: "short" });
  const id = project.id;
  for (let k = 0; k < 7; k++) await agent.advance(id); // ideate -> brief -> research -> script -> record -> assemble -> preview -> review
  writeFileSync(path.join(s.projects.folder(id), "checks.json"), JSON.stringify({ pass: true, results: [] }));
  assert.equal((await agent.projectStatus(id)).stage?.name, "review");
  return { id, agent, person, judge: new StudioApi(s, "agent:judge") };
}

test("review loop: revise sends back with fixes, then pass waits at the gate, and agreement is logged", async () => {
  const s = studio();
  const { id, agent, person, judge } = await atReview(s);

  const r1 = await judge.reviewSubmit(id, judged(3, "revise"));
  assert.equal(r1.review.round, 1);
  assert.equal(r1.project.stage?.name, "assemble");
  assert.match(r1.project.notes[0], /judge round 1: revise.*\[P1 @6s\] cut to capture-02/);
  assert.ok(existsSync(path.join(s.projects.folder(id), "review.json")));

  await agent.advance(id); // re-assembled -> preview
  await agent.advance(id); // preview -> review
  await assert.rejects(agent.reviewSubmit(id, { ...judged(4, "pass"), scores: [] }), /missing score/);
  const r2 = await judge.reviewSubmit(id, judged(4, "pass"));
  assert.equal(r2.review.round, 2);
  assert.equal(r2.project.stage?.name, "review");
  assert.equal(r2.project.waitingForPerson, true);
  await assert.rejects(judge.reviewSubmit(id, judged(4, "pass")), /waiting for the person/);

  await person.advance(id, "ship it");
  const stats = await person.tasteStats();
  assert.deepEqual(stats.map((x) => [x.brand, x.agreed, x.total]), [["EMG", 1, 1]]);
  s.close();
});

test("review loop: the third revise goes to the person", async () => {
  const s = studio();
  const { id, agent, judge, person } = await atReview(s);
  for (let round = 1; round <= 2; round++) {
    await judge.reviewSubmit(id, judged(2, "revise"));
    await agent.advance(id); // assemble -> preview
    await agent.advance(id); // preview -> review
  }
  const r3 = await judge.reviewSubmit(id, judged(2, "revise"));
  assert.equal(r3.review.verdict, "ask_person");
  assert.equal(r3.project.waitingForPerson, true);
  await person.sendBack(id, "assemble", "music is wrong");
  assert.deepEqual((await person.tasteStats())[0].agreed, 1); // judge failed it, person sent it back
  // the person's action starts a new cycle: the next review is round 1 again
  await agent.advance(id); // assemble -> preview
  await agent.advance(id); // preview -> review
  assert.equal((await judge.reviewSubmit(id, judged(4, "pass"))).review.round, 1);
  s.close();
});

test("A/B picks: person only, logged, and a picked hook becomes the title default", async () => {
  const s = studio();
  const agent = new StudioApi(s, "agent:writer");
  const person = new StudioApi(s, "person");
  const { project } = await agent.projectNew({ title: "T", brand: "EMG", format: "short" });
  const c = await agent.abCreate(project.id, { topic: "hook", question: "Which hook?", options: [{ label: "pain", value: "I spent 3 days on one jump" }, { label: "before/after", value: "Wall jumps: before vs after" }] });
  assert.deepEqual(c.options.map((o) => o.key), ["A", "B"]);
  await assert.rejects(agent.abPick(project.id, 1, "B"), /only the person/);
  await person.abPick(project.id, 1, "b", "shows the result");
  assert.equal(await s.taste.picked(project.id, "hook"), "Wall jumps: before vs after");
  const picks = await s.taste.picks("EMG");
  assert.equal(picks[0].reason, "shows the result");
  assert.deepEqual(picks[0].rejected, ["I spent 3 days on one jump"]);
  assert.ok(readFileSync(path.join(s.config.libraryDir, "lessons", "picks.jsonl"), "utf8").includes("before vs after"));
  await assert.rejects(agent.rubricPropose("Z-short", "x", "y"), /no rubric/);
  assert.match(await agent.rubricPropose("EMG-short", "Weigh payoff more", "evidence"), /proposals/);
  s.close();
});

test("review pack: frames at cuts, timed lines, audio levels, rubric", { skip: !hasFfmpeg() && "ffmpeg not installed" }, async () => {
  assert.deepEqual(frameTimes(TL), [0.2, 1.5, 2.3, 3]);
  const s = studio();
  const agent = new StudioApi(s, "agent:editor");
  const { project } = await agent.projectNew({ title: "Pack", brand: "EMG", format: "short" });
  const folder = s.projects.folder(project.id);
  mkdirSync(path.join(folder, "renders"), { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=270x480:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(folder, "renders", "preview.mp4")]);
  writeFileSync(path.join(folder, "timeline.json"), JSON.stringify(TL));
  const pack = await agent.reviewPack(project.id);
  assert.equal(pack.frames.length, 4);
  for (const f of ["contact-sheet.jpg", "pack.json", pack.frames[0].file]) assert.ok(existsSync(path.join(pack.dir, f)), f);
  assert.match(pack.frames[0].shows, /title "I added wall jumps"/);
  assert.ok(pack.audio.rmsDb.length >= 7 && pack.audio.quiet.length === 0);
  const md = readFileSync(pack.index, "utf8");
  assert.match(md, /Review round 1 of 3/);
  assert.match(md, /### hook: Hook in the first 2 seconds \(weight 3, must reach 3\)/);
  assert.match(md, /0\.1-0\.9 s: Wall jumps/);
  assert.match(md, /No rated references match yet/);
  s.close();
});

async function atReviewWithPreview() {
  const s = studio();
  const r = await atReview(s);
  mkdirSync(path.join(s.projects.folder(r.id), "renders"), { recursive: true });
  writeFileSync(path.join(s.projects.folder(r.id), "renders", "preview.mp4"), "not a real video");
  const api = new StudioApi(s, "agent:editor");
  api.reviewPack = async () => ({ dir: "", index: "pack.md", frames: [], audio: { stepS: 0.5, rmsDb: [], quiet: [] } });
  return { s, id: r.id, api };
}

test("the video judge: its review is checked and acted on like the stills judge's", async () => {
  const { id, api } = await atReviewWithPreview();
  const seen: string[][] = [];
  api.videoRunner = async (bin, args) => { seen.push([bin, ...args.slice(2)]); return { stdout: "Here you go:\n" + JSON.stringify(judged(2, "revise")) }; };
  const { review, project } = await api.reviewWatch(id);
  assert.equal(review.verdict, "revise");
  assert.equal(review.by, "agent:gemini-4-neon-high");
  assert.deepEqual(seen[0], ["agy", "--model", "gemini-4-neon-high"]);
  assert.notEqual(project.stage?.name, "review"); // sent back for the fixes
});

test("the video judge fails plainly and leaves the project at review for the stills judge", async () => {
  const { id, api } = await atReviewWithPreview();
  api.videoRunner = async () => { throw new Error("Antigravity (agy) is not installed or not on PATH"); };
  await assert.rejects(api.reviewWatch(id), (e: any) => e.code === "video_judge_failed" && /stills judge can still review/.test(e.message));
  assert.equal((await api.projectStatus(id)).stage?.name, "review");
  assert.equal((await api.reviews(id)).length, 0);
});

test("the video judge can be switched off", async () => {
  const { s, id, api } = await atReviewWithPreview();
  s.config.videoJudge.enabled = false;
  await assert.rejects(api.reviewWatch(id), (e: any) => e.code === "video_judge_off");
});
