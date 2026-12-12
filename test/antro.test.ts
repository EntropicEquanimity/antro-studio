import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { HttpAntro } from "../src/antro/client.js";
import { FakeAntro } from "../src/antro/fake.js";
import { checkPackage, parsePackage, postText } from "../src/antro/package.js";
import { compose } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";

const repo = path.resolve(import.meta.dirname, "..");
const NOTE = "Music: AI-generated with Google Flow.";

function fakeAntro(): FakeAntro {
  const a = new FakeAntro();
  a.brandList = [{ id: "b1", name: "Brand EMG" }, { id: "b2", name: "Topics" }];
  a.accountList = [
    { id: "yt", brand_id: "b1", platform: "youtube", handle: "entromakethgameth", mode: "auto", status: "connected" },
    { id: "ig", brand_id: "b1", platform: "instagram", handle: "entropymakethgameth", mode: "auto", status: "connected" },
    { id: "fb", brand_id: "b1", platform: "facebook", handle: "entro", mode: "auto", status: "disabled" },
    { id: "x", brand_id: "b1", platform: "x", handle: "EntropyMakes", mode: "manual", status: "not_connected" },
    { id: "ig-b", brand_id: "b2", platform: "instagram", handle: "topics", mode: "auto", status: "connected" },
  ];
  a.rules = { b1: "ask", b2: "auto" };
  return a;
}

const PACKAGE = `---
title: I spent 3 days on one jump
description: |
  Wall jumps finally feel right in my Unity game.
tags: [gamedev, indiedev, unity, devlog, madewithunity, wip]
---
The hook is the 3-day pain; the payoff is the clean jump at 0:12.
`;

/** A studio with a project at the Handoff stage: final render, passing checks, package.md, Flow music. */
async function setup(antro = fakeAntro()) {
  const home = mkdtempSync(path.join(tmpdir(), "studio-s4-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  let now = Date.parse("2026-12-05T02:00:00Z");
  const s = compose(loadConfig(home), { now: () => new Date((now += 1000)) }, { antro });
  (s.library as any).get = async (id: string) => (id === "mus_flow" ? { id, license: { status: "ok", source: "google-flow" } } : undefined);
  const person = new StudioApi(s, "person");
  const agent = new StudioApi(s, "agent:claude");
  const p = await s.projects.create({ title: "Wall jumps", brand: "EMG", format: "short", actor: "person" });
  const folder = s.projects.folder(p.id);
  mkdirSync(path.join(folder, "renders"), { recursive: true });
  writeFileSync(path.join(folder, "renders", "final.mp4"), "fake video v1");
  writeFileSync(path.join(folder, "checks.json"), JSON.stringify({ quality: "final", pass: true, results: [] }));
  writeFileSync(path.join(folder, "timeline.json"), JSON.stringify({ music: [{ assetId: "mus_flow" }] }));
  mkdirSync(path.join(folder, "review"), { recursive: true });
  writeFileSync(path.join(folder, "review", "01.json"), JSON.stringify({ round: 1, verdict: "pass", at: "2026-12-05T01:00:00Z" }));
  await s.docs.write(p.id, "package", PACKAGE, "agent:claude");
  while (s.projects.current(await s.projects.get(p.id))?.name !== "handoff") await s.projects.advance(p.id, "person");
  return { s, antro, person, agent, id: p.id, folder };
}

test("package: per-platform text, hashtag and length limits, the AI-music note", () => {
  const pkg = parsePackage(PACKAGE);
  assert.equal(pkg.title, "I spent 3 days on one jump");
  assert.equal(pkg.tags.length, 6);
  const ig = postText(pkg, "instagram", NOTE);
  assert.match(ig.caption, /^I spent 3 days on one jump\n\nWall jumps/);
  assert.equal((ig.caption.match(/#/g) ?? []).length, 5, "Instagram takes at most 5 hashtags");
  assert.ok(ig.caption.endsWith(NOTE));
  const yt = postText(pkg, "youtube", NOTE);
  assert.equal(yt.title, pkg.title);
  assert.match(yt.caption, /^Wall jumps finally feel right/);
  assert.equal(postText(pkg, "x").caption.startsWith("I spent 3 days on one jump"), true);
  assert.ok(checkPackage(pkg, ["youtube", "instagram", "x"], NOTE).every((c) => c.pass));

  const long = parsePackage(`---\ntitle: ${"a".repeat(101)}\ndescription: d\ninstagram: { caption: "x #a #b #c #d #e #f" }\nx: { caption: "${"y".repeat(281)}" }\n---\n`);
  const failed = checkPackage(long, ["youtube", "instagram", "x"]).filter((c) => !c.pass).map((c) => c.id);
  assert.deepEqual(failed, ["youtube-title", "instagram-hashtags", "x-caption"]);
  assert.equal(checkPackage(parsePackage("no front matter"), []).find((c) => c.id === "title")!.pass, false);
});

test("hand off: only at the Handoff stage for agents; dry run shows targets and checks", async () => {
  const t = await setup();
  await t.s.projects.sendBack(t.id, "review", "person", "again");
  await assert.rejects(t.agent.handoff(t.id), /at review; hand off happens at the Handoff stage/);
  while (t.s.projects.current(await t.s.projects.get(t.id))?.name !== "handoff") await t.s.projects.advance(t.id, "person");

  const plan = await t.agent.handoffPlan(t.id);
  assert.equal(plan.pass, true, JSON.stringify(plan.checks.filter((c) => !c.pass)));
  assert.equal(plan.brand?.name, "Brand EMG");
  // All of the brand's accounts that take shorts: disabled ones and other brands left out; manual X kept.
  assert.deepEqual(plan.accounts.map((a) => a.platform), ["youtube", "instagram", "x"]);
  assert.equal(plan.content!.source_ref, `studio:${t.id}`);
  assert.ok(plan.content!.description.endsWith(NOTE));
  assert.equal(plan.content!.posts[0].release_at, undefined, "release time left to antro's default");
  assert.equal(t.antro.content.size, 0, "a dry run sends nothing");
});

test("hand off creates one draft, submits it under the brand's rule, and finishes the stage", async () => {
  const t = await setup();
  const r = await t.agent.handoff(t.id);
  assert.equal(t.antro.content.size, 1);
  const item = [...t.antro.content.values()][0];
  assert.equal(item.source_ref, `studio:${t.id}`);
  assert.deepEqual(item.media.map((m) => [path.relative(t.folder, m.path).split(path.sep).join("/"), m.role]), [["renders/final.mp4", "main"]]);
  assert.deepEqual(r.posts.map((p) => [p.platform, p.state]), [["youtube", "awaiting_approval"], ["instagram", "awaiting_approval"], ["x", "awaiting_approval"]]);
  const p = await t.s.projects.get(t.id);
  assert.equal(p.antroDraftId, item.id);
  assert.equal(t.s.projects.current(p), undefined, "handoff was the last stage");
  assert.ok(p.events.some((e) => e.verb === "handed_off"));
  assert.ok(existsSync(path.join(t.folder, "antro.json")));

  // Handing off again (say after a fix) updates the same item instead of making a second one.
  await t.s.docs.write(t.id, "package", PACKAGE.replace("Wall jumps finally", "Wall jumps now"), "person");
  writeFileSync(path.join(t.folder, "renders", "final.mp4"), "fake video v2");
  await t.person.handoff(t.id);
  assert.equal(t.antro.content.size, 1);
  assert.match(t.antro.content.get(item.id)!.description, /Wall jumps now/);
  assert.equal(t.antro.content.get(item.id)!.media.length, 2, "a new render is added to the same item");
  assert.ok(t.antro.content.get(item.id)!.posts.every((x) => x.state === "awaiting_approval"));

  // A post the person already approved stays as it is; the others are still updated.
  t.antro.approve(item.posts[0].id);
  const again = await t.person.handoff(t.id);
  assert.deepEqual(again.posts.map((p) => p.state), ["confirmed", "awaiting_approval", "awaiting_approval"]);
  // Once every post is approved, there is nothing left to change from the studio.
  for (const x of item.posts.slice(1)) t.antro.approve(x.id);
  await assert.rejects(t.person.handoff(t.id), /already approved in antro \(confirmed, confirmed, confirmed\)/);
});

test("hand off: an account with agents off is reported, not fatal", async () => {
  const a = fakeAntro();
  a.rules.b1 = "off";
  const t = await setup(a);
  const r = await t.agent.handoff(t.id);
  assert.ok(r.posts.every((p) => p.state === "draft" && /agents are off/.test(p.error!)));
});

test("sync: published, the person's edits, and a veto come back into the studio", async () => {
  const t = await setup();
  await t.agent.handoff(t.id);
  const item = [...t.antro.content.values()][0];
  const [yt, ig, x] = item.posts;
  assert.deepEqual(await t.agent.antroSync(), [], "nothing new yet");

  t.antro.approve(yt.id);
  t.antro.publish(yt.id, "https://youtube.com/shorts/abc");
  t.antro.personEdit(ig.id, { caption: "Three days. One jump. Worth it. #gamedev" });
  t.antro.veto(x.id, "too clickbaity for X");
  const changes = await t.agent.antroSync();
  assert.deepEqual(changes.map((c) => `${c.platform}:${c.to}`), ["youtube:published", "instagram:edited by the person", "x:vetoed"]);
  assert.ok(changes.some((c) => c.platform === "youtube" && c.to === "published" && c.note === "https://youtube.com/shorts/abc"));
  assert.ok(changes.some((c) => c.platform === "instagram" && c.to === "edited by the person"));
  assert.ok(changes.some((c) => c.platform === "x" && c.to === "vetoed" && c.note === "too clickbaity for X"));

  const p = await t.s.projects.get(t.id);
  assert.ok(p.events.some((e) => e.verb === "published" && e.note?.includes("https://youtube.com/shorts/abc")));
  assert.equal(t.s.projects.current(p)?.name, "review", "a veto sends the project back to Review");
  assert.match(p.events.at(-1)!.note!, /Vetoed in antro \(x @EntropyMakes\): too clickbaity for X/);

  // The edit is saved into package.md as the person's version: a hand-edit taste signal.
  assert.equal(parsePackage((await t.s.docs.read(t.id, "package"))!).overrides.instagram?.caption, "Three days. One jump. Worth it. #gamedev");
  const edits = await t.s.taste.handEdits([t.id]);
  assert.ok(edits.some((e) => e.doc === "package"));
  // The veto is logged as a disagreement with the judge's pass.
  const dis = await t.s.taste.disagreements("EMG");
  assert.equal(dis.at(-1)?.person, "sent_back");

  assert.deepEqual(await t.agent.antroSync(), [], "each change is reported once");

  // After the fix goes back through Review, handing off again resubmits only the vetoed post.
  while (t.s.projects.current(await t.s.projects.get(t.id))?.name !== "handoff") await t.s.projects.advance(t.id, "person");
  const r = await t.agent.handoff(t.id);
  assert.deepEqual(r.posts.map((p) => `${p.platform}:${p.state}`), ["youtube:published", "instagram:awaiting_approval", "x:awaiting_approval"]);
  assert.equal(t.antro.content.size, 1);
});

test("sync: one project failing does not stop the others", async () => {
  const t = await setup();
  await t.agent.handoff(t.id);
  const item = [...t.antro.content.values()][0];
  t.antro.approve(item.posts[0].id);
  t.antro.publish(item.posts[0].id, "https://youtube.com/shorts/abc");
  const real = t.antro.getContent.bind(t.antro);
  let first = true;
  (t.antro as any).getContent = async (id: string) => { if (first) { first = false; throw new Error("antro: boom"); } return real(id); };
  await assert.rejects(t.agent.antroSync(t.id), /boom/, "a single project reports its error");
  first = true;
  const all = await t.agent.antroSync();
  assert.ok(all.some((c) => c.to === "failed" && /boom/.test(c.note ?? "")), "failure is reported, not thrown");
});

test("HttpAntro: bearer token, antro's error shape, lists, and clear messages", async () => {
  const calls: { url: string; init: any }[] = [];
  const fetcher = (async (url: string, init: any) => {
    calls.push({ url, init });
    if (url.endsWith("/accounts")) return new Response(JSON.stringify({ accounts: [{ ID: "a", BrandID: "b1", Platform: "x", Handle: "EntropyMakes", Status: "not_connected" }] }), { status: 200 });
    if (url.includes("/submit")) return new Response(JSON.stringify({ error: { code: "person_required", message: "agents can't do that" } }), { status: 403 });
    return new Response(JSON.stringify([{ id: "c1", source_ref: "studio:p1" }, { id: "c2", source_ref: "studio:p10" }]), { status: 200 });
  }) as typeof fetch;
  const a = new HttpAntro({ url: "http://127.0.0.1:7373/", token: "tok", fetch: fetcher });
  assert.deepEqual(await a.accounts(), [{ id: "a", brand_id: "b1", platform: "x", handle: "EntropyMakes", display_name: undefined, mode: "manual", status: "not_connected" }], "antro M2's Go-style keys");
  assert.equal(calls[0].url, "http://127.0.0.1:7373/api/v1/accounts");
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  assert.deepEqual((await a.findBySourceRef("studio:p1")).map((c) => c.id), ["c1"], "exact source_ref only");
  await assert.rejects(a.submit("p1"), (e: any) => e.code === "person_required" && /only the person can do this in antro/.test(e.message));
  await assert.rejects(new HttpAntro({ url: "http://x" }).accounts(), /create one on antro's Agents page/);
  const down = new HttpAntro({ url: "http://127.0.0.1:1", token: "t", fetch: (async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }); }) as any });
  await assert.rejects(down.health(), /can't reach antro at http:\/\/127\.0\.0\.1:1; is it running\? \(ECONNREFUSED\)/);
});

test("antro status maps studio brands to antro brands and says how to fix a miss", async () => {
  const t = await setup();
  const st: any = await t.agent.antroStatus();
  assert.equal(st.connected, true);
  const a = st.brands.find((b: any) => b.studioBrand === "EMG");
  assert.equal(a.antroBrand, "Brand EMG");
  assert.equal(a.accounts.length, 3);
  const b = st.brands.find((x: any) => x.studioBrand === "BLS");
  assert.match(b.problem, /set brands\.BLS\.antro in studio\.local\.yaml to the antro brand's name \(Brand EMG, Topics\)/);
});

test("HttpAntro: a token saved after startup is used without a restart", async () => {
  let token: string | undefined;
  const seen: (string | null)[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("authorization"));
    return new Response(JSON.stringify({ version: "v0.2.0" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const a = new HttpAntro({ url: "http://127.0.0.1:7373", token: () => token, fetch: fetcher });
  await assert.rejects(a.health(), /no antro token/);
  token = "late";
  assert.equal((await a.health()).version, "v0.2.0");
  assert.deepEqual(seen, ["Bearer late"]);
});
