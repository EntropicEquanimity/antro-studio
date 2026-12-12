import assert from "node:assert/strict";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { decide, newJob, nextStep, requestCheck, sweepAutoPass, waitingOn } from "../src/jobs/job.js";
import { fixedClock } from "../src/util/clock.js";

const repo = path.resolve(import.meta.dirname, "..");
const t0 = new Date("2026-12-05T10:00:00Z");
const hours = (n: number) => new Date(t0.getTime() + n * 3_600_000);

test("job: steps run in order and the preview check holds the job", () => {
  const j = newJob({ topic: "Amateur Town", research: false }, t0);
  assert.equal(j.steps.find((s) => s.key === "research")?.status, "skipped");
  assert.equal(nextStep(j)?.key, "script");
  for (const k of ["script", "clips"] as const) j.steps.find((s) => s.key === k)!.status = "done";
  assert.equal(nextStep(j)?.key, "rough");
  requestCheck(j, { pass: "ask", vetoHours: 12 }, t0);
  assert.equal(waitingOn(j), "person-check");
  assert.equal(j.check.autoPassAt, undefined, "ask brands never auto-pass");
  assert.equal(sweepAutoPass(j, hours(100)), false);
  decide(j, "approve", "person", hours(1));
  assert.equal(waitingOn(j), "person-voice");
});

test("job: auto brands pass after the veto window unless vetoed", () => {
  const j = newJob({ topic: "x" }, t0);
  requestCheck(j, { pass: "auto", vetoHours: 12 }, t0);
  assert.equal(sweepAutoPass(j, hours(11)), false);
  assert.equal(sweepAutoPass(j, hours(12)), true);
  assert.equal(j.check.status, "approved");
  assert.equal(j.check.by, "auto");

  const v = newJob({ topic: "y" }, t0);
  for (const k of ["research", "script", "clips"] as const) v.steps.find((x) => x.key === k)!.status = "done";
  requestCheck(v, { pass: "auto", vetoHours: 12 }, t0);
  decide(v, "veto", "person", hours(2), "captions too small");
  assert.equal(v.check.status, "vetoed");
  assert.equal(nextStep(v)?.key, "rough", "the helper redoes the rough preview");
  assert.equal(sweepAutoPass(v, hours(50)), false, "a veto stays a veto");
});

test("go: a helper cannot approve its own check or run past it; the person can decide", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "studio-go-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  cpSync(path.join(repo, "library", "formats"), path.join(home, "library", "formats"), { recursive: true });
  cpSync(path.join(repo, "library", "styles"), path.join(home, "library", "styles"), { recursive: true });
  const cfg = loadConfig(home);
  cfg.brands.EMG.gates = { script: "pause", review: "pause" };
  const s = compose(cfg, fixedClock("2026-12-05T10:00:00Z"));
  const person = new StudioApi(s, "person");
  const agent = new StudioApi(s, "agent:claude");

  const { id } = await person.goStart({ topic: "Amateur Town", brand: "EMG", research: true });
  const g = await agent.goGet(id);
  assert.equal(g.waitingOn, "agent");
  assert.equal(g.next, "research");
  assert.equal((g as any).policy.pass, "ask", "EMG asks by default");
  assert.equal((await new StudioApi(s, "person").goGet(id)).job?.research, true);

  await assert.rejects(agent.goStep(id, "final", "done"), /not been approved/);
  await assert.rejects(agent.goDecide(id, "approve"), /only the person/);
  await assert.rejects(agent.goReadyForCheck(id), /rough preview first/);
  await assert.rejects(person.goDecide(id, "approve"), /no preview waiting/);
  assert.match(await agent.goPrompt(id), /Amateur Town/);
});

test("go: an existing draft waiting at the script gate enters Go, and a second start does not duplicate it", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "studio-go-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  cpSync(path.join(repo, "library", "formats"), path.join(home, "library", "formats"), { recursive: true });
  cpSync(path.join(repo, "library", "styles"), path.join(home, "library", "styles"), { recursive: true });
  const cfg = loadConfig(home);
  cfg.brands.EMG.gates = { script: "pause", review: "pause" };
  const s = compose(cfg, fixedClock("2026-12-05T10:00:00Z"));
  const agent = new StudioApi(s, "agent:claude");
  const p = await agent.projectNew({ title: "the wall snap", brand: "EMG", format: "short" });
  for (let i = 0; i < 6; i++) {
    const v = await agent.projectStatus(p.project.id);
    if (v.waitingForPerson) break;
    await agent.advance(p.project.id);
  }
  const waiting = await agent.projectStatus(p.project.id);
  assert.equal(waiting.waitingForPerson, true, "the draft is held at a gate");
  const started = await agent.goStart({ topic: "the wall snap", brand: "EMG", project: p.project.id });
  assert.equal(started.id, p.project.id);
  assert.equal((await agent.projectStatus(p.project.id)).waitingForPerson, false);
  await assert.rejects(agent.goStart({ topic: "the wall snap", brand: "EMG" }), /already running/);
});

test("go: waitingOn is person-review when the project waits at the review gate", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "studio-go-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  cpSync(path.join(repo, "library", "formats"), path.join(home, "library", "formats"), { recursive: true });
  cpSync(path.join(repo, "library", "styles"), path.join(home, "library", "styles"), { recursive: true });
  const cfg = loadConfig(home);
  cfg.brands.EMG.gates = { review: "pause" };
  const s = compose(cfg, fixedClock("2026-12-05T10:00:00Z"));
  const person = new StudioApi(s, "person");
  const { id } = await person.goStart({ topic: "Amateur Town", brand: "EMG", research: false });
  const agent = new StudioApi(s, "agent:claude");
  for (let i = 0; i < 20; i++) {
    const cur = s.projects.current(await s.projects.get(id));
    if (cur?.name === "review") break;
    await s.projects.advance(id, cur!.status === "awaiting_person" ? "person" : "agent:claude");
  }
  await s.projects.advance(id, "agent:claude");
  const cur = s.projects.current(await s.projects.get(id));
  assert.equal(cur?.name, "review");
  assert.equal(cur?.status, "awaiting_person");
  assert.equal((await agent.goGet(id)).waitingOn, "person-review");
});
