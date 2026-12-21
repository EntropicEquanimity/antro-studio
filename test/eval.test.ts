import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { DownloadError } from "../src/downloaders/types.js";
import type { Probe, Prober } from "../src/library/types.js";
import type { Downloader } from "../src/references/downloader.js";
import { EvalStore, evalShuffleOrder, variantFfmpegArgs, type EvalItem } from "../src/taste/eval.js";
import type { PackRunner } from "../src/taste/pack.js";
import { loadRubric, type JudgeInput } from "../src/taste/rubric.js";
import { startUi } from "../src/ui/server.js";

const repo = path.resolve(import.meta.dirname, "..");
const lib = path.join(repo, "library");

const GOOD_PROBE: Probe = {
  durationMs: 12_000,
  width: 1080,
  height: 1920,
  fps: 30,
  loudnessLufs: -14,
  truePeakDb: -1.5,
};

const QUIET_PROBE: Probe = {
  durationMs: 12_000,
  width: 1080,
  height: 1920,
  fps: 30,
  loudnessLufs: -39,
  truePeakDb: -26,
};

function makeFakeRunner(recorded: { file: string; args: readonly string[] }[] = []): PackRunner {
  return async (file, args) => {
    recorded.push({ file, args: [...args] });
    if (args.includes("-print_format")) {
      return {
        stdout: JSON.stringify({
          format: { duration: "4.0" },
          streams: [{ codec_type: "video", width: 1080, height: 1920 }],
        }),
        stderr: "",
      };
    }
    if (args.includes("null")) {
      return {
        stdout: "RMS_level=-18.2\nRMS_level=-17.5\nRMS_level=-19.0\nRMS_level=-18.0\n",
        stderr: "",
      };
    }
    const out = args.at(-1);
    if (out && out !== "-") writeFileSync(out, "fake-media");
    return { stdout: "", stderr: "" };
  };
}

function makeStudio(opts: { probe?: Probe; downloader?: Downloader; runner?: PackRunner } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "studio-eval-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  for (const d of ["formats", "styles", "rubrics"]) {
    cpSync(path.join(lib, d), path.join(home, "library", d), { recursive: true });
  }
  let now = Date.parse("2026-12-20T10:00:00Z");
  const clock = { now: () => new Date((now += 1000)) };
  const cfg = loadConfig(home);
  const s = compose(cfg, clock);
  const prober: Prober = { async probe() { return opts.probe ?? GOOD_PROBE; } };
  s.eval = new EvalStore(s.config, {
    prober,
    downloader: opts.downloader ?? s.downloader,
    library: s.library,
    taste: s.taste,
    clock,
    runner: opts.runner ?? makeFakeRunner(),
  });
  return { s, home };
}

function judgeInput(brand: string, score: number, verdict: JudgeInput["verdict"], over: Record<string, number> = {}, withFix = verdict !== "pass"): JudgeInput {
  const r = loadRubric(lib, brand, "short");
  return {
    scores: r.criteria.map((c) => ({ criterion: c.id, score: over[c.id] ?? score, evidence: [{ atS: 1, note: "checked frame" }] })),
    fixes: withFix ? [{ priority: 1, stage: "assemble", atS: 2, fix: "tighten opening" }] : [],
    verdict,
    summary: "blind eval review",
  };
}

test("eval add copies .mp4, writes item.json, and validates brand/file/url", async () => {
  const fakeDownloader: Downloader = {
    name: "fake",
    async download(url) {
      throw new DownloadError("unsupported", `no extractor for ${url} (supported: instagram)`);
    },
  };
  const { s, home } = makeStudio({ downloader: fakeDownloader });
  try {
    const api = new StudioApi(s, "person");
    const clip = path.join(home, "my-short.mp4");
    writeFileSync(clip, "fake-mp4-bytes");

    const item = await api.evalAdd({ file: clip, brand: "EMG", source: "own", note: "Wall jump demo" });
    assert.match(item.id, /^e_20261220_/);
    assert.equal(item.brand, "EMG");
    assert.equal(item.format, "short");
    assert.equal(item.source, "own");
    assert.equal(item.origin, path.resolve(clip));
    assert.equal(item.note, "Wall jump demo");
    assert.equal(item.addedBy, "person");
    assert.equal(readFileSync(s.eval.clipPath(item.id), "utf8"), "fake-mp4-bytes");

    const disk = JSON.parse(readFileSync(path.join(s.eval.itemDir(item.id), "item.json"), "utf8"));
    assert.deepEqual(disk, item);

    // Rejects unknown brand, bad extension, missing file, and unsupported URL cleanly.
    await assert.rejects(api.evalAdd({ file: clip, brand: "NOPE", source: "own" }), (e: any) => e.code === "unknown_brand");
    const mov = path.join(home, "clip.mov");
    writeFileSync(mov, "x");
    await assert.rejects(api.evalAdd({ file: mov, brand: "EMG", source: "own" }), (e: any) => e.code === "bad_file");
    await assert.rejects(api.evalAdd({ file: path.join(home, "missing.mp4"), brand: "EMG", source: "own" }), (e: any) => e.code === "bad_file");
    await assert.rejects(api.evalAdd({ url: "https://youtube.com/shorts/abc", brand: "EMG", source: "public" }), (e: any) => e.code === "unsupported_url" && /no extractor/.test(e.message));
  } finally {
    s.close();
  }
});

test("variantFfmpegArgs builds expected args for all four variant kinds", () => {
  const cut = variantFfmpegArgs({ kind: "cut-hook", input: "in.mp4", output: "out.mp4", durationS: 20 });
  assert.ok(cut.includes("-ss") && cut[cut.indexOf("-ss") + 1] === "3");
  assert.equal(cut.at(-1), "out.mp4");
  assert.throws(() => variantFfmpegArgs({ kind: "cut-hook", input: "in.mp4", output: "out.mp4", durationS: 2.5 }), /too short/);

  const quiet = variantFfmpegArgs({ kind: "quiet", input: "in.mp4", output: "out.mp4", durationS: 20 });
  assert.ok(quiet.includes("-af") && quiet[quiet.indexOf("-af") + 1] === "volume=-25dB");
  assert.ok(quiet.includes("-c:v") && quiet[quiet.indexOf("-c:v") + 1] === "copy");

  const frozen = variantFfmpegArgs({ kind: "frozen", input: "in.mp4", output: "out.mp4", durationS: 20 });
  const fc = frozen[frozen.indexOf("-filter_complex") + 1];
  assert.match(fc, /trim=start=6/);
  assert.match(fc, /between\(t,6,14\)/);
  assert.match(fc, /overlay=/);
  assert.ok(frozen.includes("0:a?"));
  assert.ok(frozen.includes("-c:a") && frozen[frozen.indexOf("-c:a") + 1] === "copy");

  const ph = variantFfmpegArgs({ kind: "placeholder", input: "in.mp4", output: "out.mp4", durationS: 20 });
  const vf = ph[ph.indexOf("-vf") + 1];
  assert.match(vf, /drawbox=.*color=gray@1.*between\(t,7,13\)/);
  assert.match(vf, /drawtext=.*text='FOOTAGE NEEDED'.*between\(t,7,13\)/);
  assert.ok(ph.includes("-c:a") && ph[ph.indexOf("-c:a") + 1] === "copy");
});

test("eval variant creates a flawed child item via ffmpeg and sets parent/source/variant", async () => {
  const calls: { file: string; args: readonly string[] }[] = [];
  const { s, home } = makeStudio({ runner: makeFakeRunner(calls) });
  try {
    const api = new StudioApi(s, "person");
    const clip = path.join(home, "src.mp4");
    writeFileSync(clip, "orig");
    const parent = await api.evalAdd({ file: clip, brand: "EMG", source: "own", note: "Demo" });
    const child = await api.evalVariant(parent.id, "quiet");

    assert.equal(child.source, "variant");
    assert.equal(child.parent, parent.id);
    assert.equal(child.variant, "quiet");
    assert.equal(child.brand, "EMG");
    assert.ok(existsSync(s.eval.clipPath(child.id)));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes("volume=-25dB"));
  } finally {
    s.close();
  }
});

test("evalShuffleOrder is deterministic and avoids adjacent parents/variants while interleaving brands", () => {
  const items: EvalItem[] = [
    { id: "e_20261220_p1_aaaa", brand: "EMG", format: "short", source: "own", origin: "/a.mp4", addedAt: "t1", addedBy: "person" },
    { id: "e_20261220_v1_bbbb", brand: "EMG", format: "short", source: "variant", origin: "/a.mp4", parent: "e_20261220_p1_aaaa", variant: "quiet", addedAt: "t2", addedBy: "person" },
    { id: "e_20261220_p2_cccc", brand: "BLS", format: "short", source: "own", origin: "/b.mp4", addedAt: "t3", addedBy: "person" },
    { id: "e_20261220_v2_dddd", brand: "BLS", format: "short", source: "variant", origin: "/b.mp4", parent: "e_20261220_p2_cccc", variant: "frozen", addedAt: "t4", addedBy: "person" },
    { id: "e_20261220_p3_eeee", brand: "EMG", format: "short", source: "public", origin: "/c.mp4", addedAt: "t5", addedBy: "person" },
    { id: "e_20261220_p4_ffff", brand: "BLS", format: "short", source: "public", origin: "/d.mp4", addedAt: "t6", addedBy: "person" },
  ];
  const order1 = evalShuffleOrder(items).map((x) => x.id);
  const order2 = evalShuffleOrder([...items].reverse()).map((x) => x.id);
  assert.deepEqual(order1, order2, "shuffle must be deterministic regardless of input order");

  const byId = new Map(items.map((x) => [x.id, x]));
  const family = (id: string) => byId.get(id)!.parent ?? id;
  for (let i = 1; i < order1.length; i++) {
    assert.notEqual(family(order1[i]), family(order1[i - 1]), "parent and variant must not be adjacent");
    assert.notEqual(byId.get(order1[i])!.brand, byId.get(order1[i - 1])!.brand, "brands should interleave");
  }
});

test("nextToLabel hides judge data, tracks progress, and supports skip + undo", async () => {
  const { s, home } = makeStudio();
  try {
    const person = new StudioApi(s, "person");
    const judge = new StudioApi(s, "agent:eval-judge");
    const c1 = path.join(home, "c1.mp4");
    const c2 = path.join(home, "c2.mp4");
    writeFileSync(c1, "1");
    writeFileSync(c2, "2");
    const a = await person.evalAdd({ file: c1, brand: "EMG", source: "own" });
    const b = await person.evalAdd({ file: c2, brand: "BLS", source: "public" });

    // Judge both items BEFORE the person labels them.
    await judge.evalJudgeSubmit(a.id, judgeInput("EMG", 4, "pass"));
    await judge.evalJudgeSubmit(b.id, judgeInput("BLS", 2, "revise"));

    const n1 = await person.evalNextToLabel();
    assert.deepEqual(n1.progress, { done: 0, total: 2 });
    assert.equal(n1.canUndo, false);
    assert.ok(n1.item);
    assert.equal((n1.item as any).verdict, undefined);
    assert.equal((n1.item as any).weighted, undefined);
    assert.equal((n1.item as any).scores, undefined);
    assert.equal((n1.item as any).hasJudge, undefined);

    const skipped = await person.evalNextToLabel({ skip: [n1.item.id] });
    assert.ok(skipped.item && skipped.item.id !== n1.item.id);

    await person.evalLabel(n1.item.id, "pass", "great hook");
    const n2 = await person.evalNextToLabel();
    assert.deepEqual(n2.progress, { done: 1, total: 2 });
    assert.equal(n2.canUndo, true);
    assert.ok(n2.item && n2.item.id !== n1.item.id);

    const undone = await person.evalUndoLabel();
    assert.equal(undone?.item, n1.item.id);
    const n3 = await person.evalNextToLabel();
    assert.deepEqual(n3.progress, { done: 0, total: 2 });
    assert.equal(n3.item?.id, n1.item.id);
  } finally {
    s.close();
  }
});

test("evalLabel and evalUndoLabel are person-only and evalList exposes booleans only", async () => {
  const { s, home } = makeStudio();
  try {
    const person = new StudioApi(s, "person");
    const agent = new StudioApi(s, "agent:claude");
    const clip = path.join(home, "one.mp4");
    writeFileSync(clip, "mp4");
    const item = await person.evalAdd({ file: clip, brand: "EMG", source: "own" });

    await assert.rejects(agent.evalLabel(item.id, "pass"), (e: any) => e.code === "person_only");
    await assert.rejects(agent.evalUndoLabel(), (e: any) => e.code === "person_only");
    await assert.rejects(agent.evalNextToLabel(), (e: any) => e.code === "person_only");

    await person.evalLabel(item.id, "send_back", "secret owner note");
    const list = await agent.evalList();
    assert.equal(list.length, 1);
    assert.equal(list[0].hasPack, false);
    assert.equal(list[0].hasLabel, true);
    assert.equal(list[0].hasJudge, false);
    const raw = JSON.stringify(list);
    assert.doesNotMatch(raw, /send_back/);
    assert.doesNotMatch(raw, /secret owner note/);
  } finally {
    s.close();
  }
});

test("evalJudgeSubmit settles with the rubric and stores settled verdict plus rawVerdict", async () => {
  const { s, home } = makeStudio();
  try {
    const person = new StudioApi(s, "person");
    const judge = new StudioApi(s, "agent:eval-judge");
    const clip = path.join(home, "one.mp4");
    writeFileSync(clip, "mp4");
    const item = await person.evalAdd({ file: clip, brand: "EMG", source: "own" });

    // Clean pass stays pass.
    const ok = await judge.evalJudgeSubmit(item.id, judgeInput("EMG", 4, "pass"), "agent:eval-judge");
    assert.equal(ok.verdict, "pass");
    assert.equal(ok.rawVerdict, "pass");
    assert.equal(ok.rubric, "EMG-short");
    assert.equal(ok.rubricVersion, 1);
    assert.equal(ok.weighted, 4);

    // Must-pass failure (hook: 2 < minScore 3) downgrades pass -> revise -> ask_person (maxRounds: 1) while keeping rawVerdict: "pass".
    const downgraded = await judge.evalJudgeSubmit(item.id, judgeInput("EMG", 4, "pass", { hook: 2 }, true), "agent:eval-judge");
    assert.equal(downgraded.verdict, "ask_person");
    assert.equal(downgraded.rawVerdict, "pass");

    // Missing fix when scores fail pass mark is rejected by settleReview.
    await assert.rejects(judge.evalJudgeSubmit(item.id, judgeInput("EMG", 2, "pass", {}, false)), (e: any) => e.code === "bad_review");

    const lines = readFileSync(s.eval.judgeFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[1].verdict, "ask_person");
    assert.equal(lines[1].rawVerdict, "pass");
  } finally {
    s.close();
  }
});

test("eval pack builds without a timeline, includes non-blocking checks, lessons and picks", async () => {
  const { s, home } = makeStudio({ probe: QUIET_PROBE, runner: makeFakeRunner() });
  try {
    const person = new StudioApi(s, "person");
    await person.lessonsWrite("EMG", "- Keep hooks punchy in frame 1.\n");
    const clip = path.join(home, "quiet.mp4");
    writeFileSync(clip, "mp4");
    const item = await person.evalAdd({ file: clip, brand: "EMG", source: "own", note: "Quiet cut" });

    const pack = await person.evalPack(item.id);
    assert.ok(existsSync(pack.index));
    assert.ok(existsSync(path.join(pack.dir, "pack.json")));
    assert.ok(existsSync(path.join(pack.dir, "contact-sheet.jpg")));
    assert.ok(pack.frames.length >= 2);
    assert.ok(pack.frames.every((f) => f.shows === ""));

    const packJson = JSON.parse(readFileSync(path.join(pack.dir, "pack.json"), "utf8"));
    assert.equal(packJson.timeline, undefined);
    assert.equal(packJson.scriptText, undefined);
    assert.equal(packJson.round, 1);
    assert.equal(packJson.maxRounds, 1);
    assert.equal(packJson.project.id, item.id);
    assert.equal(packJson.project.title, "Quiet cut");
    // Loudness failed (-39 LUFS), yet pack still built and shows the check result.
    assert.equal(packJson.checks.pass, false);
    assert.ok(packJson.checks.results.some((r: any) => r.id === "loudness" && r.pass === false));

    const md = readFileSync(pack.index, "utf8");
    assert.match(md, /Review round 1 of 1/);
    assert.match(md, /Keep hooks punchy in frame 1/);
    assert.match(md, /-39 LUFS/);

    const list = await person.evalList();
    assert.equal(list[0].hasPack, true);
  } finally {
    s.close();
  }
});

test("web UI eval routes serve next item, clip ranges, label, and undo without judge data", async () => {
  const { s, home } = makeStudio();
  const ui = await startUi(s, new StudioApi(s, "person"), {
    port: 0,
    token: "evaltok",
    assets: { html: "", js: "", css: "" },
  });
  try {
    const person = new StudioApi(s, "person");
    const judge = new StudioApi(s, "agent:eval-judge");
    const clip = path.join(home, "clip.mp4");
    writeFileSync(clip, "0123456789");
    const item = await person.evalAdd({ file: clip, brand: "EMG", source: "own" });
    await judge.evalJudgeSubmit(item.id, judgeInput("EMG", 4, "pass"));

    const nextRes = await fetch(`${ui.url}/api/eval/next`);
    assert.equal(nextRes.status, 200);
    const next = await nextRes.json();
    assert.equal(next.item.id, item.id);
    assert.deepEqual(next.progress, { done: 0, total: 1 });
    assert.equal(next.item.verdict, undefined);

    const clipRes = await fetch(`${ui.url}/eval/clip/${item.id}`, { headers: { range: "bytes=2-5" } });
    assert.equal(clipRes.status, 206);
    assert.equal(clipRes.headers.get("content-type"), "video/mp4");
    assert.equal(await clipRes.text(), "2345");

    // Token required on POST
    assert.equal((await fetch(`${ui.url}/api/eval/label`, { method: "POST", body: JSON.stringify({ item: item.id, verdict: "pass" }) })).status, 403);

    const lblRes = await fetch(`${ui.url}/api/eval/label`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-studio-token": "evaltok" },
      body: JSON.stringify({ item: item.id, verdict: "send_back", reason: "slow start" }),
    });
    assert.equal(lblRes.status, 200);

    const afterLabel = await (await fetch(`${ui.url}/api/eval/next`)).json();
    assert.equal(afterLabel.item, null);
    assert.deepEqual(afterLabel.progress, { done: 1, total: 1 });
    assert.equal(afterLabel.canUndo, true);

    const undoRes = await fetch(`${ui.url}/api/eval/undo`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-studio-token": "evaltok" },
      body: "{}",
    });
    assert.equal(undoRes.status, 200);
    const afterUndo = await (await fetch(`${ui.url}/api/eval/next`)).json();
    assert.equal(afterUndo.item.id, item.id);
    assert.deepEqual(afterUndo.progress, { done: 0, total: 1 });
  } finally {
    await ui.close();
    s.close();
  }
});
