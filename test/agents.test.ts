import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StudioApi } from "../src/api/api.js";
import { compose } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { createMcpServer, mcpActor } from "../src/mcp/server.js";
import { checkScript, estimateMs, parseScript, recordingSheet } from "../src/script/script.js";
import { loadFormat } from "../src/styles/styles.js";
import { fixedClock } from "../src/util/clock.js";

const repo = path.resolve(import.meta.dirname, "..");

function studio() {
  const home = mkdtempSync(path.join(tmpdir(), "studio-s2-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  cpSync(path.join(repo, "library", "formats"), path.join(home, "library", "formats"), { recursive: true });
  cpSync(path.join(repo, "library", "styles"), path.join(home, "library", "styles"), { recursive: true });
  return compose(loadConfig(home), fixedClock("2026-12-04T13:00:00Z"));
}

const SCRIPT = `---
hook: I broke wall jumps for three days
hooks: [I broke wall jumps for three days, This one bug ate my week, "Wall jumps: before vs after"]
targetSeconds: 10
style: devlog-punchy
---

## Hook
VO: I broke wall jumps for three days.
TEXT: 3 DAYS. ONE BUG.
SHOT: player slides off the wall, slowed down

## Fix
- VO: The wall check ran before the jump buffer.
VO: Swapping two lines fixed it.
SHOT: side by side, before and after
`;

test("script: parse, estimate, check and recording sheet", () => {
  const s = parseScript(SCRIPT);
  assert.equal(s.hook, "I broke wall jumps for three days");
  assert.equal(s.hooks.length, 3);
  assert.deepEqual(s.beats.map((b) => b.title), ["Hook", "Fix"]);
  assert.equal(s.beats[1].vo.length, 2);
  assert.equal(s.beats[0].shots[0], "player slides off the wall, slowed down");
  assert.ok(Math.abs(estimateMs(s) - (20 / 2.7) * 1000) < 2);

  const short = loadFormat(path.join(repo, "library"), "short");
  assert.ok(checkScript(s, short).every((r) => r.pass || r.severity === "warn"));
  const noHook = checkScript(parseScript("## A\nVO: hi"), short);
  assert.equal(noHook.find((r) => r.id === "hook")!.pass, false);
  const long = parseScript(`---\nhook: x\n---\n## A\nVO: ${"word ".repeat(600)}`);
  assert.equal(checkScript(long, short).find((r) => r.id === "length")!.pass, false);

  const sheet = recordingSheet("Wall jump", s);
  assert.match(sheet.markdown, /> I broke wall jumps for three days\./);
  assert.match(sheet.markdown, /1\. \[ \] player slides off the wall/);
  assert.match(sheet.html, /<p>Swapping two lines fixed it\.<\/p>/);
});

test("ideas: add, promote into a project at Brief, no double promote", async () => {
  const s = studio();
  const agent = new StudioApi(s, "agent:test");
  const idea = await agent.ideaAdd({ title: "Wall jump fixed", brand: "EMG", format: "short", hooks: ["a", "b", "c"], source: "git:Game" });
  assert.equal((await agent.ideaList("new")).length, 1);
  const v = await agent.ideaPromote(idea.id);
  assert.equal(v.stage?.name, "brief");
  assert.deepEqual(v.files, ["idea.md"]);
  assert.equal((await agent.ideaGet(idea.id)).project, v.project.id);
  await assert.rejects(agent.ideaPromote(idea.id), /already project/);
  await assert.rejects(agent.ideaAdd({ title: "x", brand: "Z", format: "short" }), /unknown brand/);
  s.close();
});

test("docs: history keeps versions and records the person's hand edits", async () => {
  const s = studio();
  const agent = new StudioApi(s, "agent:writer");
  const { project } = await agent.projectNew({ title: "T", brand: "EMG", format: "short" });
  await agent.docWrite(project.id, "script", "v1");
  const file = path.join(s.projects.folder(project.id), "script.md");
  writeFileSync(file, "v1 edited by hand");
  await agent.docWrite(project.id, "script", "v2");
  const h = await s.docs.history(project.id, "script");
  assert.deepEqual(h.map((x) => x.actor), ["agent:writer", "person", "agent:writer"]);
  assert.equal(readFileSync(h[1].file, "utf8"), "v1 edited by hand");
  await assert.rejects(agent.docWrite(project.id, "nope", "x"), /unknown document/);
  s.close();
});

test("agents: gates, take over, licences and the person's powers", async () => {
  const s = studio();
  const agent = new StudioApi(s, "agent:a");
  const person = new StudioApi(s, "person");
  const { project } = await agent.projectNew({ title: "T", brand: "EMG", format: "short" });
  const id = project.id;
  for (let i = 0; i < 6; i++) await agent.advance(id); // ideate, brief, research, script, record, assemble -> preview
  await agent.docWrite(id, "script", SCRIPT);
  assert.equal((await agent.scriptCheck(id)).pass, true);
  await agent.recordSheet(id);
  assert.ok(existsSync(path.join(s.projects.folder(id), "recording.html")));

  const paused = await agent.advance(id);
  assert.equal(paused.waitingForPerson, true);
  assert.equal(paused.stage?.name, "preview");
  await assert.rejects(agent.advance(id), /waiting for the person/);
  await assert.rejects(agent.docWrite(id, "script", "sneaky"), /waiting for the person/);
  await assert.rejects(agent.sendBack(id, "brief", "redo"), /waiting for the person/);

  await person.sendBack(id, "preview", "hook is too slow");
  const back = await agent.projectStatus(id);
  assert.equal(back.stage?.name, "preview");
  assert.deepEqual(back.notes, ["person: hook is too slow"]);

  await assert.rejects(agent.takeOver(id), /only the person/);
  await person.takeOver(id);
  await assert.rejects(agent.docWrite(id, "script", "x"), /taken over/);
  await assert.rejects(agent.handBack(id), /only the person/);
  await person.handBack(id);
  await agent.docWrite(id, "script", SCRIPT);

  await agent.advance(id); // pauses at the preview gate again
  const rev = await person.advance(id, "looks good");
  assert.equal(rev.stage?.name, "review");
  const waiting = await agent.advance(id); // pauses at the final review gate
  assert.equal(waiting.waitingForPerson, true);
  assert.equal((await person.projectList({ waiting: true })).length, 1);
  s.close();
});

test("mcp: the server lists the tools and acts as an agent", async () => {
  assert.equal(mcpActor(undefined), "agent:claude");
  assert.equal(mcpActor("person"), "agent:claude");
  assert.equal(mcpActor("writer"), "agent:writer");

  const s = studio();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(s, "agent:mcp").connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const n of ["idea_add", "idea_promote", "project_advance", "doc_write", "script_check", "recording_sheet", "assemble", "render", "lib_search", "game_activity"]) {
    assert.ok(names.includes(n), `missing ${n}`);
  }
  assert.ok(!names.some((n) => /take_over|hand_back|delete/.test(n)), "person-only tools must not be exposed");

  const call = async (name: string, args: Record<string, unknown>) => {
    const r: any = await client.callTool({ name, arguments: args });
    return { error: !!r.isError, data: JSON.parse(r.content[0].text) };
  };
  const idea = await call("idea_add", { title: "Grapple", brand: "EMG", format: "short", hooks: ["x", "y", "z"] });
  assert.equal(idea.data.createdBy, "agent:mcp");
  const p = await call("idea_promote", { id: idea.data.id });
  const id = p.data.project.id;
  await call("project_advance", { id }); // brief
  await call("project_advance", { id }); // research
  await call("doc_write", { id, doc: "script", text: SCRIPT });
  assert.equal((await call("script_check", { id })).data.pass, true);
  await call("project_advance", { id }); // script
  await call("project_advance", { id }); // record
  await call("project_advance", { id }); // assemble
  const gate = await call("project_advance", { id }); // pauses at preview gate
  assert.equal(gate.data.waitingForPerson, true);
  const refused = await call("project_advance", { id });
  assert.equal(refused.error, true);
  assert.equal(refused.data.error, "awaiting_person");
  await client.close();
  s.close();
});

test("niche profile: starting point, set, partial update, MCP and brand check", async () => {
  const s = studio();
  const api = new StudioApi(s, "agent:claude");
  const a0 = await api.nicheGet("EMG") as any;
  assert.equal(a0.saved, false);
  assert.match(a0.niche, /Amateur Town/);
  assert.equal(((await api.nicheGet("BLS")) as any).niche, "");
  const set = await api.nicheSet("BLS", { niche: "Retro tech stories", languages: ["en", "zh", "zh-Hant"], exampleChannels: ["Techmoan", "  "] });
  assert.equal(set.saved, true);
  assert.deepEqual(set.languages, ["en", "zh-Hant"]);
  assert.equal(set.updatedBy, "agent:claude");
  await api.nicheSet("BLS", { tone: "dry" });
  const b = await api.nicheGet("BLS") as any;
  assert.equal(b.niche, "Retro tech stories");
  assert.equal(b.tone, "dry");
  assert.deepEqual(b.exampleChannels, ["Techmoan"]);
  assert.equal(((await api.nicheGet()) as any[]).length, 2);
  await assert.rejects(api.nicheGet("Z"), /unknown brand/);
  await assert.rejects(api.nicheSet("BLS", { languages: ["klingon"] }), /unknown language/);

  const [ct, st] = InMemoryTransport.createLinkedPair();
  await createMcpServer(s).connect(st);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(ct);
  const r: any = await client.callTool({ name: "niche_get", arguments: { brand: "BLS" } });
  assert.equal(JSON.parse(r.content[0].text).niche, "Retro tech stories");
});

test("ideas: keep, drop, more-like-this and make-a-video log taste signals the agent can read", async () => {
  const s = studio();
  const person = new StudioApi(s, "person");
  const a = await person.ideaAdd({ title: "Wall jump fixed", brand: "EMG", format: "short", hooks: ["a", "b", "c"], hookAssets: ["hok_x", "", "hok_z"], angle: "the bug was the fun part", why: "relatable" });
  const b = await person.ideaAdd({ title: "Chores", brand: "EMG", format: "short" });
  const c = await person.ideaAdd({ title: "Roof builder", brand: "EMG", format: "short" });
  const got = await person.ideaGet(a.id);
  assert.deepEqual([got.angle, got.why, got.hookAssets], ["the bug was the fun part", "relatable", ["hok_x", "", "hok_z"]]);
  assert.equal((await person.ideaKeep(a.id)).status, "kept");
  const more = await person.ideaMoreLike(c.id, "I like the cozy ones");
  assert.deepEqual([more.status, more.moreLikeThis], ["kept", true]);
  assert.equal((await person.ideaDrop(b.id, "boring")).status, "dropped");
  const v = await person.ideaPromote(a.id); // promoting a kept idea works
  assert.equal(v.stage?.name, "brief");
  assert.match(await person.docRead(v.project.id, "idea").then((d: any) => d.text ?? String(d)), /the bug was the fun part/);
  await assert.rejects(person.ideaKeep(a.id), /already project/);
  const log = await new StudioApi(s, "agent:test").ideaFeedback("EMG");
  assert.deepEqual(log.map((x) => [x.title, x.verdict, x.note]), [["Wall jump fixed", "keep", undefined], ["Roof builder", "more", "I like the cozy ones"], ["Chores", "drop", "boring"], ["Wall jump fixed", "make", undefined]]);
  assert.deepEqual((await person.ideaFeedback("BLS")), []);
  assert.match(await person.ideaPrompt("EMG"), /idea_feedback for brand EMG/);
  await assert.rejects(person.ideaPrompt("Z"), /unknown brand/);
  s.close();
});

test("script options: an agent saves drafts, the person compares and picks one, which becomes script.md", async () => {
  const s = studio();
  const person = new StudioApi(s, "person");
  const agent = new StudioApi(s, "agent:test");
  const v = await person.projectNew({ title: "Amateur Town", brand: "EMG", format: "short" });
  const id = v.project.id;
  const mk = (hook: string, shot: string) => `---\nhook: ${hook}\nhooks: [${hook}]\ntargetSeconds: 20\nstyle: devlog-punchy\n---\n## Hook\nVO: ${hook}.\nTEXT: BIG\nSHOT: ${shot}\n`;
  assert.equal(await agent.scriptOptionsGet(id), undefined);
  await assert.rejects(agent.scriptOptionsSet(id, { options: [{ title: "only one", markdown: mk("a", "x") }] }), /2 to 4/);
  await assert.rejects(agent.scriptOptionsSet(id, { options: [{ title: "a", markdown: "no beats" }, { title: "b", markdown: "x" }] }), /script.md format/);
  const set = await agent.scriptOptionsSet(id, { options: [
    { title: "Well boss", pitch: "funny", markdown: mk("The well is my boss", "well clip") },
    { title: "Friend ruins it", markdown: mk("My friend ruined my town", "NEW two players on one island") },
    { title: "Satisfying", markdown: mk("Watch this snap", "wall snap") },
  ] });
  assert.equal(set!.options.length, 3);
  assert.deepEqual(set!.options.map((o) => [o.newShots, o.haveShots]), [[0, 1], [1, 0], [0, 1]]);
  assert.match(await person.scriptOptionsPrompt(id), /script_options_set/);
  const checked = await person.scriptOptionPick(id, "2", { markdown: mk("My friend ruined my town twice", "NEW edited") });
  assert.ok(checked.estimatedSeconds >= 0);
  assert.match((await person.docRead(id, "script")).text ?? "", /twice/);
  assert.equal((await person.scriptOptionsGet(id))!.pickedId, "2");
  await assert.rejects(person.scriptOptionPick(id, "9"), /no script option/);
  const fb = await agent.scriptFeedback("EMG");
  assert.deepEqual([fb[0].picked, fb[0].edited, fb[0].options.length], ["Friend ruins it", true, 3]);
  s.close();
});

test("research: an agent files a sourced report, the person saves a standout as a reference", async () => {
  const s = studio();
  const person = new StudioApi(s, "person");
  const agent = new StudioApi(s, "agent:test");
  const src = [{ title: "A post", url: "https://example.com/a" }, { title: "Another", url: "https://example.com/b", note: "comments" }];
  const base = { summary: "Cozy builders are everywhere.", sources: src };
  await assert.rejects(agent.researchSet("EMG", { ...base, sources: [] }), /needs sources/);
  await assert.rejects(agent.researchSet("Z", base), /unknown brand/);
  await assert.rejects(agent.researchSet("EMG", base), /at least one topic/);
  await assert.rejects(agent.researchSet("EMG", { ...base, topics: [{ name: "x", why: "y", sources: [] }] }), /needs at least one source/);
  await assert.rejects(agent.researchSet("EMG", { ...base, topics: [{ name: "x", why: "y", sources: [3] }] }), /only 2/);
  await assert.rejects(agent.researchSet("EMG", { ...base, hooks: [{ pattern: "p", example: "e", hookAsset: "hok_nope", sources: [1] }] }), /no library hook/);
  const full = {
    ...base,
    topics: [{ name: "Co-op city builders", why: "many clips", heat: 5, sources: [1, 2] }],
    hooks: [{ pattern: "Big claim", example: "This game has no rules", sources: [1] }],
    formats: [{ name: "Vertical meme cut", note: "fast", seconds: 20, sources: [2] }],
    standouts: [{ url: "https://www.instagram.com/p/AAA/", title: "Cozy clip", why: "tight edit" }],
  };
  const r = await agent.researchSet("EMG", full);
  assert.equal(r.id, "rsh_emg-2026-12-04");
  assert.equal(r.topics[0].heat, 5);
  assert.equal((await person.researchList("EMG")).length, 1);
  assert.equal((await person.researchList("BLS")).length, 0);
  assert.match(person.researchPrompt("EMG"), /research_set/);
  // The standout goes through the existing reference flow (stubbed: no network in tests).
  let calls = 0;
  (s.references as any).addUrl = async (url: string) => { calls++; return { id: "ref_cozy" }; };
  assert.deepEqual(await person.researchStandoutSave(r.id, "https://www.instagram.com/p/AAA/"), { reference: "ref_cozy", already: false });
  assert.deepEqual(await person.researchStandoutSave(r.id, "https://www.instagram.com/p/AAA/"), { reference: "ref_cozy", already: true });
  assert.equal(calls, 1);
  await assert.rejects(person.researchStandoutSave(r.id, "https://nope.example/x"), /not a standout/);
  // A re-run the same day replaces the report but keeps what was already saved.
  const again = await agent.researchSet("EMG", { ...full, summary: "Updated." });
  assert.equal(again.summary, "Updated.");
  assert.equal(again.standouts[0].referenceId, "ref_cozy");
  assert.equal((await person.researchList()).length, 1);
  s.close();
});

test("research: MCP tools save and read a report", async () => {
  const s = studio();
  const server = createMcpServer(s, "agent:test");
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: any) => JSON.parse(((await client.callTool({ name, arguments: args })) as any).content[0].text);
  const saved = await call("research_set", { brand: "EMG", summary: "s", topics: [{ name: "t", why: "w", sources: [1] }], sources: [{ title: "x", url: "https://example.com" }] });
  assert.equal(saved.brand, "EMG");
  assert.equal((await call("research_list", { brand: "EMG" })).length, 1);
  assert.equal((await call("research_get", { id: saved.id })).summary, "s");
  assert.equal((await call("research_get", { id: "rsh_nope" })).error, "no_report");
  s.close();
});
