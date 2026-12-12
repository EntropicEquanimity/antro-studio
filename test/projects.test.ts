import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_STAGES } from "../src/config/config.js";
import { Projects } from "../src/projects/projects.js";
import { fixedClock } from "../src/util/clock.js";

const brands = { EMG: { gates: { script: "pause" as const, review: "pause" as const } }, BLS: { gates: {} }, C: { gates: { preview: "pause" as const, review: "pause" as const } } };

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-proj-"));
  return new Projects(dir, DEFAULT_STAGES, brands, fixedClock("2026-12-04T13:00:00Z"));
}

const agent = "agent:editor";
const stageOf = (p: any) => p.stages.find((s: any) => s.status === "active" || s.status === "awaiting_person");

async function advanceTo(ps: Projects, id: string, stage: string, actor = agent) {
  for (let i = 0; i < 20; i++) {
    const p = await ps.get(id);
    if (stageOf(p).name === stage) return p;
    await ps.advance(id, stageOf(p).status === "awaiting_person" ? "person" : actor);
  }
  throw new Error("never reached " + stage);
}

test("a new project starts at ideate; carousels skip recording", async () => {
  const ps = setup();
  const short = await ps.create({ title: "Wall jump", brand: "EMG", format: "short", actor: agent });
  assert.equal(stageOf(short).name, "ideate");
  const car = await ps.create({ title: "Five tips", brand: "BLS", format: "carousel", actor: agent });
  assert.equal(car.stages.find((s) => s.name === "record")!.status, "skipped");
  assert.equal((await ps.list()).length, 2);
});

test("unknown brand is refused", async () => {
  await assert.rejects(setup().create({ title: "x", brand: "Z", format: "short", actor: agent }), /unknown brand/);
});

test("the script gate pauses an agent until the person continues", async () => {
  const ps = setup();
  const p = await ps.create({ title: "Wall jump", brand: "EMG", format: "short", actor: agent });
  await advanceTo(ps, p.id, "script");
  const paused = await ps.advance(p.id, agent);
  assert.equal(stageOf(paused).status, "awaiting_person");
  await assert.rejects(ps.advance(p.id, agent), /waiting for the person/);
  const cont = await ps.advance(p.id, "person");
  assert.equal(stageOf(cont).name, "record");
});

test("brand without gates flows through script and record; preview gate pauses when configured", async () => {
  const ps = setup();
  const p = await ps.create({ title: "Why bees dance", brand: "BLS", format: "long", actor: agent });
  await advanceTo(ps, p.id, "script");
  const afterScript = await ps.advance(p.id, agent);
  assert.equal(stageOf(afterScript).name, "record", "B has no script gate");
  const afterRec = await ps.advance(p.id, agent);
  assert.equal(stageOf(afterRec).name, "assemble", "helpers handle recording/capture by default");
});

test("take over locks agents out; send back reopens a stage", async () => {
  const ps = setup();
  const p = await ps.create({ title: "Wall jump", brand: "EMG", format: "short", actor: agent });
  await ps.takeOver(p.id);
  await assert.rejects(ps.advance(p.id, agent), /taken over/);
  await ps.handBack(p.id);
  await advanceTo(ps, p.id, "assemble");
  const back = await ps.sendBack(p.id, "script", "agent:judge", "hook is too slow");
  assert.equal(stageOf(back).name, "script");
  assert.equal(back.stages.find((s) => s.name === "record")!.status, "pending");
  assert.equal(back.events.at(-1)!.note, "hook is too slow");
});

test("go videos skip the preview gate; non-go videos still pause there", async () => {
  const ps = setup();
  const plain = await ps.create({ title: "Plain", brand: "C", format: "short", actor: agent });
  await advanceTo(ps, plain.id, "preview");
  assert.equal(stageOf(await ps.advance(plain.id, agent)).status, "awaiting_person", "non-go pauses at preview");

  const go = await ps.create({ title: "Go", brand: "C", format: "short", actor: agent });
  await ps.markGo(go.id);
  await advanceTo(ps, go.id, "preview");
  const after = await ps.advance(go.id, agent);
  assert.equal(stageOf(after).name, "review", "go passes preview without the person");
  const paused = await ps.advance(go.id, agent);
  assert.equal(stageOf(paused).status, "awaiting_person", "go still pauses at review");
});

test("a go video already paused at preview can be advanced by an agent", async () => {
  const ps = setup();
  const p = await ps.create({ title: "Late go", brand: "C", format: "short", actor: agent });
  await advanceTo(ps, p.id, "preview");
  assert.equal(stageOf(await ps.advance(p.id, agent)).status, "awaiting_person");
  await assert.rejects(ps.advance(p.id, agent), /waiting for the person/);
  await ps.markGo(p.id);
  assert.equal(stageOf(await ps.advance(p.id, agent)).name, "review");
});
