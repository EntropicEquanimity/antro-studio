import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { TasteSignals } from "../src/taste/signals.js";
import { fixedClock } from "../src/util/clock.js";
import { buildReport, cohenKappa, loadTasteData, renderMarkdown, wilson, type Report } from "../tools/taste-report/report.js";

const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "test", "fixtures", "taste-home");

async function fixtureReport(window?: number): Promise<Report> {
  return buildReport(await loadTasteData(fixture, { git: false }), { window });
}

function tmpHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "taste-report-"));
  writeFileSync(path.join(home, "studio.yaml"), "libraryDir: library\nprojectsDir: projects\n");
  mkdirSync(path.join(home, "library", "lessons"), { recursive: true });
  return home;
}

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = `${createHash("sha256").update(readFileSync(p)).digest("hex")}@${statSync(p).mtimeMs}`;
    }
  };
  walk(dir);
  return out;
}

test("agreement per brand and overall on the fixture", async () => {
  const r = await fixtureReport();
  assert.equal(r.coverage.total, 30);
  assert.equal(r.coverage.first, "2026-09-03");
  assert.equal(r.coverage.last, "2026-11-25");
  assert.equal(r.coverage.warning, undefined);
  assert.ok(r.coverage.brands.BLS.warning);
  assert.equal(r.coverage.brands.EMG.warning, undefined);
  const { EMG, BLS } = r.agreement.brands;
  assert.deepEqual([EMG.n, EMG.agreed, EMG.rate, EMG.last10Rate], [20, 13, 0.65, 0.7]);
  assert.deepEqual([BLS.n, BLS.agreed, BLS.rate, BLS.last10Rate], [10, 6, 0.6, 0.6]);
  assert.deepEqual([r.agreement.overall.n, r.agreement.overall.agreed, r.agreement.overall.rate], [30, 19, 0.633]);
  assert.deepEqual(EMG.wilson, [0.433, 0.819]);
  assert.deepEqual(BLS.wilson, [0.313, 0.832]);
});

test("monthly and rolling rates", async () => {
  const r = await fixtureReport();
  assert.deepEqual(r.overTime.brands.EMG.monthly, [
    { month: "2026-09", n: 7, agreed: 4, rate: 0.571 },
    { month: "2026-10", n: 8, agreed: 5, rate: 0.625 },
    { month: "2026-11", n: 5, agreed: 4, rate: 0.8 },
  ]);
  assert.deepEqual(r.overTime.brands.BLS.monthly.map((m) => [m.month, m.n, m.rate]), [["2026-09", 4, 0.75], ["2026-10", 3, 0.333], ["2026-11", 3, 0.667]]);
  assert.deepEqual(r.overTime.brands.EMG.rolling.map((w) => [w.from, w.to, w.rate, w.partial]), [[1, 10, 0.6, false], [11, 20, 0.7, false]]);
  const r5 = await fixtureReport(8);
  assert.deepEqual(r5.overTime.brands.BLS.rolling.map((w) => [w.n, w.partial]), [[8, false], [2, true]]);
});

test("agreement before and after each lessons update", async () => {
  const r = await fixtureReport();
  const [u1, u2] = r.lessons.EMG;
  assert.equal(u1.at, "2026-10-05T10:00:00.000Z");
  assert.equal(u1.source, "log");
  assert.deepEqual([u1.before, u1.after, u1.diffPoints], [{ n: 8, rate: 0.5 }, { n: 8, rate: 0.75 }, 25]);
  assert.deepEqual([u2.before, u2.after, u2.diffPoints, u2.note], [{ n: 8, rate: 0.75 }, { n: 4, rate: 0.75 }, null, "n too small"]);
  assert.equal(r.lessons.BLS, undefined);
  assert.match(renderMarkdown(r), /n too small/);
});

test("disagreement kinds, sub-splits and top criteria", async () => {
  const d = (await fixtureReport()).disagreements;
  assert.equal(d.total, 11);
  const { too_lenient, too_strict, escalated_then_approved, other } = d.kinds;
  assert.deepEqual([too_lenient.count, too_strict.count, escalated_then_approved.count, other.count], [5, 4, 2, 0]);
  assert.deepEqual([too_lenient.share, too_strict.share, escalated_then_approved.share], [0.455, 0.364, 0.182]);
  assert.deepEqual(too_lenient.byBrand, { EMG: 3, BLS: 2 });
  assert.deepEqual(too_lenient.split, { script: 1, unknown: 2, vetoed_in_antro: 1, record: 1 });
  assert.deepEqual(too_lenient.topCriteria.map((c) => [c.criterion, c.count]), [["hook", 5], ["visuals", 3], ["clarity", 2], ["pacing", 2], ["audio", 1]]);
  assert.deepEqual(too_strict.split, { rubric_gate: 2, judge_call: 2 });
  assert.deepEqual(too_strict.topCriteria.map((c) => [c.criterion, c.count]), [["clarity", 2], ["pacing", 2], ["hook", 1]]);
  assert.deepEqual(escalated_then_approved.topCriteria.map((c) => [c.criterion, c.count]), [["pacing", 2], ["audio", 1], ["hook", 1]]);
  assert.deepEqual(d.byRound, [
    { round: 1, n: 25, disagreed: 7, rate: 0.28 },
    { round: 2, n: 3, disagreed: 2, rate: 0.667 },
    { round: 3, n: 2, disagreed: 2, rate: 1 },
  ]);
});

test("other signal volumes", async () => {
  const s = (await fixtureReport()).signals;
  assert.deepEqual(s.EMG, { abPicks: 4, abPicksWithReason: 2, abReasonShare: 0.5, scriptSignals: 3, scriptsEdited: 2, scriptEditedShare: 0.667, handEdits: 3, ideaVerdicts: { keep: 2, drop: 1, make: 1 } });
  assert.deepEqual([s.BLS.abPicks, s.BLS.handEdits, s.BLS.ideaVerdicts], [2, 1, { keep: 1, more: 1 }]);
});

test("warns plainly when fewer than 20 judged reviews exist", async () => {
  const home = tmpHome();
  const rows = [1, 2, 3, 4, 5].map((k) => ({ at: `2026-10-0${k}T12:00:00.000Z`, project: `x${k}`, brand: "EMG", round: 1, judge: "pass", person: "approved", agreed: true }));
  writeFileSync(path.join(home, "library", "lessons", "agreement.jsonl"), rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
  const r = buildReport(await loadTasteData(home, { git: false }));
  assert.equal(r.coverage.warning, "Only 5 judged reviews so far: too few for firm conclusions. Numbers below are what exists.");
  assert.ok(renderMarkdown(r).includes("Only 5 judged reviews so far: too few for firm conclusions."));
  const empty = buildReport(await loadTasteData(tmpHome(), { git: false }));
  assert.equal(empty.agreement.overall.rate, null);
});

test("file-time fallback when only the lessons file exists", async () => {
  const home = tmpHome();
  const lessons = path.join(home, "library", "lessons");
  const rows = [["2026-10-01", "approved"], ["2026-10-20", "sent_back"]].map(([d, person], k) => ({ at: `${d}T12:00:00.000Z`, project: `y${k}`, brand: "EMG", round: 1, judge: "pass", person, agreed: person === "approved" }));
  writeFileSync(path.join(lessons, "agreement.jsonl"), rows.map((x) => JSON.stringify(x)).join("\n") + "\n");
  writeFileSync(path.join(lessons, "emg.md"), "x\n");
  const when = new Date("2026-10-10T08:00:00Z");
  utimesSync(path.join(lessons, "emg.md"), when, when);
  const r = buildReport(await loadTasteData(home, { git: false }));
  assert.equal(r.lessons.EMG.length, 1);
  assert.equal(r.lessons.EMG[0].source, "file-time");
  assert.equal(r.lessons.EMG[0].at, "2026-10-10T08:00:00.000Z");
  assert.deepEqual([r.lessons.EMG[0].before.n, r.lessons.EMG[0].after.n], [1, 1]);
  assert.match(renderMarkdown(r), /file-time \(last update only\)/);
});

test("lessons updates from the log and the file are merged and deduplicated", async () => {
  const home = tmpHome();
  const lessons = path.join(home, "library", "lessons");
  writeFileSync(path.join(lessons, "lessons-updates.jsonl"), JSON.stringify({ at: "2026-10-05T10:00:00.000Z", brand: "EMG", chars: 5 }) + "\n");
  writeFileSync(path.join(lessons, "emg.md"), "x\n");
  const data = await loadTasteData(home, { git: false });
  assert.deepEqual(data.lessons.map((l) => l.source), ["log"]);
});

test("writeLessons logs the update and lessonsUpdates reads it", async () => {
  const home = tmpHome();
  const lib = path.join(home, "library");
  const ts = new TasteSignals(lib, (id) => path.join(home, "projects", id), fixedClock("2026-12-01T09:00:00.000Z"));
  await ts.writeLessons("EMG", "hello");
  await new TasteSignals(lib, (id) => path.join(home, "projects", id), fixedClock("2026-12-02T09:00:00.000Z")).writeLessons("BLS", "abc\n");
  assert.deepEqual(await ts.lessonsUpdates(), [
    { at: "2026-12-01T09:00:00.000Z", brand: "EMG", chars: 5 },
    { at: "2026-12-02T09:00:00.000Z", brand: "BLS", chars: 4 },
  ]);
  assert.deepEqual(await ts.lessonsUpdates("BLS"), [{ at: "2026-12-02T09:00:00.000Z", brand: "BLS", chars: 4 }]);
  assert.equal(readFileSync(path.join(lib, "lessons", "lessons-updates.jsonl"), "utf8").trim().split("\n").length, 2);
});

test("the command is read-only and prints nothing private", () => {
  const before = snapshot(fixture);
  const run = (...args: string[]) => execFileSync(process.execPath, ["--import", "tsx", "tools/taste-report/main.ts", "--home", fixture, ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, ENTRO_MUTE: "1" } });
  const md = run();
  const json = run("--json");
  assert.deepEqual(snapshot(fixture), before);
  assert.equal(JSON.parse(json).coverage.total, 30);
  for (const out of [md, json]) {
    assert.doesNotMatch(out, /SECRET|SENSITIVE/);
    assert.doesNotMatch(out, /\bp\d{2}\b/);
  }
});

test("cohenKappa handles exact, chance, inverse, mixed and undefined cases", () => {
  assert.equal(cohenKappa(0, 0, 0, 0), null);
  assert.equal(cohenKappa(5, 0, 0, 0), null); // pe === 1 (all pass)
  assert.equal(cohenKappa(0, 0, 0, 5), null); // pe === 1 (all send_back)
  assert.equal(cohenKappa(6, 0, 0, 4), 1);
  assert.equal(cohenKappa(2, 2, 2, 2), 0);
  assert.equal(cohenKappa(0, 5, 5, 0), -1);
  assert.equal(cohenKappa(7, 2, 1, 10), 0.694);
});

test("offline blind eval report: cells, Wilson, kappa, per brand/source/rubric, unmatched counts", async () => {
  const home = tmpHome();
  const evalDir = path.join(home, "library", "eval");
  const addItem = (id: string, brand: string, source: "own" | "public" | "variant") => {
    const dir = path.join(evalDir, "items", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "item.json"), JSON.stringify({
      id, brand, format: "short", source, origin: `/tmp/${id}.mp4`, note: "SECRET_NOTE", addedAt: "2026-12-20T00:00:00Z", addedBy: "person",
    }));
  };
  addItem("e_1", "EMG", "own");
  addItem("e_2", "EMG", "own");
  addItem("e_3", "EMG", "variant");
  addItem("e_4", "EMG", "public");
  addItem("e_5", "BLS", "own");
  addItem("e_6", "BLS", "variant");
  addItem("e_7", "EMG", "own"); // labelled only
  addItem("e_8", "BLS", "public"); // judged only

  const labels = [
    { item: "e_1", verdict: "send_back", reason: "SECRET_REASON", at: "2026-12-20T10:00:00Z", by: "person" },
    { item: "e_1", verdict: "pass", reason: "SECRET_REASON_2", at: "2026-12-20T10:01:00Z", by: "person" }, // latest wins
    { item: "e_2", verdict: "pass", at: "2026-12-20T10:02:00Z", by: "person" },
    { item: "e_3", verdict: "send_back", at: "2026-12-20T10:03:00Z", by: "person" },
    { item: "e_4", verdict: "send_back", at: "2026-12-20T10:04:00Z", by: "person" },
    { item: "e_5", verdict: "pass", at: "2026-12-20T10:05:00Z", by: "person" },
    { item: "e_6", verdict: "send_back", at: "2026-12-20T10:06:00Z", by: "person" },
    { item: "e_7", verdict: "pass", at: "2026-12-20T10:07:00Z", by: "person" },
  ];
  writeFileSync(path.join(evalDir, "labels.jsonl"), labels.map((x) => JSON.stringify(x)).join("\n") + "\n");

  const judge = [
    { item: "e_1", rubric: "EMG-short", rubricVersion: 1, verdict: "pass", rawVerdict: "pass", weighted: 4.1, scores: [], at: "2026-12-20T11:00:00Z", by: "agent:eval-judge" },
    { item: "e_2", rubric: "EMG-short", rubricVersion: 1, verdict: "ask_person", rawVerdict: "revise", weighted: 3.1, scores: [], at: "2026-12-20T11:01:00Z", by: "agent:eval-judge" },
    { item: "e_3", rubric: "EMG-short", rubricVersion: 1, verdict: "revise", rawVerdict: "revise", weighted: 2.5, scores: [], at: "2026-12-20T11:02:00Z", by: "agent:eval-judge" },
    { item: "e_4", rubric: "EMG-short", rubricVersion: 2, verdict: "pass", rawVerdict: "pass", weighted: 3.8, scores: [], at: "2026-12-20T11:03:00Z", by: "agent:eval-judge" },
    { item: "e_5", rubric: "BLS-short", rubricVersion: 1, verdict: "pass", rawVerdict: "pass", weighted: 4.0, scores: [], at: "2026-12-20T11:04:00Z", by: "agent:eval-judge" },
    { item: "e_6", rubric: "BLS-short", rubricVersion: 1, verdict: "pass", rawVerdict: "pass", weighted: 3.7, scores: [], at: "2026-12-20T11:05:00Z", by: "agent:eval-judge" },
    { item: "e_6", rubric: "BLS-short", rubricVersion: 1, verdict: "ask_person", rawVerdict: "pass", weighted: 3.2, scores: [], at: "2026-12-20T11:06:00Z", by: "agent:eval-judge" }, // latest wins
    { item: "e_8", rubric: "BLS-short", rubricVersion: 1, verdict: "pass", rawVerdict: "pass", weighted: 4.2, scores: [], at: "2026-12-20T11:07:00Z", by: "agent:eval-judge" },
  ];
  writeFileSync(path.join(evalDir, "judge.jsonl"), judge.map((x) => JSON.stringify(x)).join("\n") + "\n");

  const r = buildReport(await loadTasteData(home, { git: false }));
  const ev = r.offlineEval;
  assert.equal(ev.labelledNotJudged, 1);
  assert.equal(ev.judgedNotLabelled, 1);

  assert.deepEqual([ev.overall.n, ev.overall.agreed, ev.overall.rate, ev.overall.kappa], [6, 4, 0.667, 0.333]);
  assert.deepEqual(ev.overall.wilson, wilson(4, 6));
  assert.deepEqual([ev.overall.bothPass, ev.overall.bothSendBack, ev.overall.tooLenient, ev.overall.tooStrict], [2, 2, 1, 1]);
  assert.ok(ev.overall.warning && /Only 6 blind eval clips/.test(ev.overall.warning));

  assert.deepEqual([ev.brands.EMG.n, ev.brands.EMG.agreed, ev.brands.EMG.rate, ev.brands.EMG.kappa], [4, 2, 0.5, 0]);
  assert.deepEqual([ev.brands.EMG.bothPass, ev.brands.EMG.bothSendBack, ev.brands.EMG.tooLenient, ev.brands.EMG.tooStrict], [1, 1, 1, 1]);
  assert.deepEqual([ev.brands.BLS.n, ev.brands.BLS.agreed, ev.brands.BLS.rate, ev.brands.BLS.kappa], [2, 2, 1, 1]);

  assert.deepEqual([ev.sources.own.n, ev.sources.own.agreed, ev.sources.own.tooStrict], [3, 2, 1]);
  assert.deepEqual([ev.sources.public.n, ev.sources.public.agreed, ev.sources.public.tooLenient], [1, 0, 1]);
  assert.deepEqual([ev.sources.variant.n, ev.sources.variant.agreed, ev.sources.variant.kappa], [2, 2, null]);

  assert.equal(ev.byRubricVersion["EMG-short v1"].n, 3);
  assert.equal(ev.byRubricVersion["EMG-short v2"].n, 1);
  assert.equal(ev.byRubricVersion["BLS-short v1"].n, 2);

  const md = renderMarkdown(r);
  const agreementIdx = md.indexOf("## Agreement");
  const evalIdx = md.indexOf("## Offline eval (blind)");
  const overTimeIdx = md.indexOf("## Over time");
  assert.ok(agreementIdx >= 0 && evalIdx > agreementIdx && overTimeIdx > evalIdx, "Offline eval section must follow Agreement");
  assert.match(md, /Labelled, not judged: 1\. Judged, not labelled: 1\./);
  assert.match(md, /source: variant \| 2 \| 2 \| 100\.0% \| .* \| n\/a \|/);
  assert.match(md, /EMG-short v1/);
  assert.doesNotMatch(md, /SECRET_/);
  assert.doesNotMatch(md, /\be_1\b/);
});
