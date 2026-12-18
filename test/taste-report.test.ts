import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { TasteSignals } from "../src/taste/signals.js";
import { fixedClock } from "../src/util/clock.js";
import { buildReport, loadTasteData, renderMarkdown, type Report } from "../tools/taste-report/report.js";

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
