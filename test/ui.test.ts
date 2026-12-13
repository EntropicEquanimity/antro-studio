import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose, type Studio } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { Ollama, suggestTags } from "../src/ai/ollama.js";
import { startUi, type UiServer } from "../src/ui/server.js";
import { loadWebAssets } from "../src/ui/assets.js";

const TOKEN = "t0ken";

describe("web UI server", () => {
  let studio: Studio, ui: UiServer, home: string;
  const base = () => ui.url;
  const call = (m: string, p: string, body?: unknown, h: Record<string, string> = {}) =>
    fetch(base() + p, { method: m, headers: { "content-type": "application/json", "x-studio-token": TOKEN, ...h }, body: body === undefined ? undefined : JSON.stringify(body) });

  before(async () => {
    home = mkdtempSync(path.join(tmpdir(), "studio-ui-"));
    writeFileSync(path.join(home, "studio.yaml"), "port: 0\nantro: { url: http://127.0.0.1:9 }\n");
    studio = compose(loadConfig(home));
    const llm = { status: async () => ({ running: true, model: "m", installed: true, models: ["m"] }), generate: async () => '{"tags":["Synth","chill"],"description":"Calm synth."}' };
    ui = await startUi(studio, new StudioApi(studio, "person"), { port: 0, token: TOKEN, llm, assets: await loadWebAssets() });
  });
  after(async () => { await ui.close(); studio.close(); });

  it("serves the page with the token and a bundle that compiles", async () => {
    const html = await (await fetch(base() + "/")).text();
    assert.match(html, new RegExp(`content="${TOKEN}"`));
    const js = await (await fetch(base() + "/app.js")).text();
    assert.ok(js.length > 50_000, "react app bundled");
  });

  it("says which version it runs, and an older or silent studio on the port counts as stale", async () => {
    const { probe, isStale } = await import("../src/ui/background.js");
    const port = Number(new URL(base()).port);
    const found = await probe(port);
    assert.equal(found.up, true);
    assert.equal(found.version, "dev");
    assert.equal(isStale(found, "dev"), false, "a git clone never restarts");
    assert.equal(isStale({ up: true, version: "0.2.3" }, "0.2.5"), true);
    assert.equal(isStale({ up: true, version: "" }, "0.2.5"), true, "a studio that predates /version");
    assert.equal(isStale({ up: true, version: "0.2.5" }, "0.2.5"), false);
    assert.equal(isStale({ up: false, version: "" }, "0.2.5"), false);
  });

  it("refuses to be framed by other sites", async () => {
    const r = await fetch(base() + "/");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.match(r.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  });

  it("rejects foreign hosts and origins, and changes without the token", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      http.get(base() + "/api/meta", { headers: { host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode ?? 0); }).on("error", reject);
    });
    assert.equal(status, 403);
    assert.equal((await call("GET", "/api/meta", undefined, { origin: "http://evil.example" })).status, 403);
    assert.equal((await fetch(base() + "/api/projects", { method: "POST", body: "{}" })).status, 403);
  });

  it("runs the person's flow: new video, edit script, advance, send back", async () => {
    const made = await (await call("POST", "/api/projects", { title: "Wall jumps", brand: "EMG", format: "short" })).json();
    const id = made.project.id;
    assert.equal((await call("PUT", `/api/projects/${id}/docs/script`, { text: "hello" })).status, 200);
    const doc = await (await call("GET", `/api/projects/${id}/docs/script`)).json();
    assert.equal(doc.text, "hello");
    const adv = await (await call("POST", `/api/projects/${id}/advance`, {})).json();
    assert.ok(adv.project.stages.some((s: any) => s.status === "done"));
    const detail = await (await call("GET", `/api/projects/${id}`)).json();
    assert.equal(detail.project.id, id);
    const inbox = await (await call("GET", "/api/inbox")).json();
    assert.equal(inbox.total, 1);
    assert.equal((await call("POST", `/api/projects/${id}/take-over`)).status, 200);
    assert.equal((await call("POST", `/api/projects/${id}/send-back`, { stage: "brief" })).status, 400);
  });

  it("saves and returns the niche profile", async () => {
    const before = await (await call("GET", "/api/niche")).json();
    assert.equal(before.length, 2);
    const r = await call("PUT", "/api/niche/BLS", { niche: "Space history", languages: ["en", "es"], exampleChannels: ["Kurzgesagt"] });
    assert.equal(r.status, 200);
    const b = (await (await call("GET", "/api/niche")).json()).find((x: any) => x.brand === "BLS");
    assert.equal(b.niche, "Space history");
    assert.equal(b.updatedBy, "person");
    assert.equal((await call("PUT", "/api/niche/Z", { niche: "x" })).status >= 400, true);
  });

  it("returns plain errors for unknown things", async () => {
    const r = await call("GET", "/api/projects/nope");
    assert.ok(r.status >= 400 && (await r.json()).message);
    assert.equal((await call("GET", "/api/nothing")).status, 404);
  });

  it("serves only whitelisted files, with ranges", async () => {
    const lib = studio.config.libraryDir;
    mkdirSync(lib, { recursive: true });
    writeFileSync(path.join(lib, "a.mp3"), "0123456789");
    writeFileSync(path.join(lib, "secret.yaml"), "x");
    const r = await fetch(base() + "/file/library/a.mp3", { headers: { range: "bytes=2-4" } });
    assert.equal(r.status, 206);
    assert.equal(await r.text(), "234");
    assert.equal((await fetch(base() + "/file/library/secret.yaml")).status, 404);
    assert.equal((await fetch(base() + "/file/library/..%2Fstudio.yaml")).status, 404);
    assert.equal((await fetch(base() + "/file/project/x/project.json")).status, 404);
  });

  it("adds an uploaded file to the library, and needs the token to do it", async () => {
    const send = (name: string, token?: string) => fetch(base() + `/api/library/upload?name=${encodeURIComponent(name)}`, { method: "POST", headers: token ? { "x-studio-token": token } : {}, body: "not really audio" });
    assert.equal((await send("calm.mp3")).status, 403);
    const r = await send("calm.mp3", TOKEN);
    assert.equal(r.status, 200);
    assert.ok(["added", "skipped"].includes((await r.json()).status));
    assert.equal((await fetch(base() + "/api/library/upload?name=", { method: "POST", headers: { "x-studio-token": TOKEN }, body: "x" })).status, 400);
  });

  it("takes a voice recording and game clips for a video", async () => {
    const made = await (await call("POST", "/api/projects", { title: "Recorded", brand: "EMG", format: "short" })).json();
    const send = (role: string, name: string) => fetch(base() + `/api/projects/${made.project.id}/media?role=${role}&name=${name}`, { method: "POST", headers: { "x-studio-token": TOKEN }, body: "bytes" });
    assert.equal((await fetch(base() + `/api/projects/${made.project.id}/media?role=voice&name=v.webm`, { method: "POST", body: "x" })).status, 403);
    assert.equal((await send("voice", "voice.webm")).status, 200);
    const r = await (await send("capture", "run.mp4")).json();
    assert.equal(r.voice, "voice.webm");
    assert.equal(r.captures.length, 1);
    assert.deepEqual(await (await call("GET", `/api/projects/${made.project.id}/media`)).json(), r);
  });

  it("records voiceover takes, picks one and joins them into the voice file", async () => {
    const { execFileSync } = await import("node:child_process");
    const made = await (await call("POST", "/api/projects", { title: "Spoken", brand: "EMG", format: "short" })).json();
    const id = made.project.id;
    const wav = path.join(tmpdir(), `take-${Date.now()}.wav`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=300:d=1", wav]);
    const send = async (line: number) => fetch(base() + `/api/projects/${id}/voice/take?line=${line}&name=take.wav`, { method: "POST", headers: { "x-studio-token": TOKEN }, body: readFileSync(wav) });
    assert.equal((await send(1)).status >= 400, true, "no script, so no line 1");
    const first = await send(0);
    assert.equal(first.status, 200);
    const { take, state } = await first.json();
    assert.equal(take.k, 1);
    assert.equal(state.source, "whole");
    assert.equal((await fetch(base() + `/file/project/${id}/media/takes/0/take-1.wav`)).status, 200);
    assert.equal((await call("POST", `/api/projects/${id}/voice/build`, {})).status, 200);
    assert.match((await (await call("GET", `/api/projects/${id}/media`)).json()).voice, /^voice\.wav$/);
  });

  it("lists references and rejects a verdict for a missing one", async () => {
    const list = await call("GET", "/api/references");
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(await list.json()));
    assert.ok((await call("POST", "/api/references/ref_nope/verdict", { rating: 4, why: "x" })).status >= 400);
  });

  it("reports render progress, and an unknown video fails plainly", async () => {
    const idle = await (await call("GET", "/api/projects/nope/render")).json();
    assert.equal(idle.state, "idle");
    const r = await call("POST", "/api/projects/nope/render", { quality: "preview" });
    assert.equal(r.status, 200); // started in the background
    await new Promise((x) => setTimeout(x, 50));
    const after = await (await call("GET", "/api/projects/nope/render")).json();
    assert.equal(after.state, "failed");
    assert.ok(after.error);
  });

  it("shows the judge's agreement and rubrics, and lets the person edit one", async () => {
    mkdirSync(path.join(studio.config.libraryDir, "rubrics"), { recursive: true });
    writeFileSync(path.join(studio.config.libraryDir, "rubrics", "EMG-short.yaml"), ["name: EMG-short", "brand: EMG", "format: short", "version: 1", "passScore: 3.6", "criteria:", "  - id: hook", "    title: Hook", "    weight: 3", "    question: Q?", "    anchors: { 1: a, 3: b, 5: c }"].join(String.fromCharCode(10)) + String.fromCharCode(10));
    const t = await (await call("GET", "/api/taste")).json();
    assert.ok(Array.isArray(t.agreement) && Array.isArray(t.picks) && Array.isArray(t.proposals));
    const rs = await (await call("GET", "/api/rubrics")).json();
    assert.equal(rs[0].passScore, 3.6);
    assert.equal((await call("PUT", "/api/rubrics/EMG-short", { passScore: 3.9 }, { "x-studio-token": "wrong" })).status, 403);
    const ok = await call("PUT", "/api/rubrics/EMG-short", { passScore: 3.9, criteria: [{ id: "hook", weight: 4 }] });
    assert.equal((await ok.json()).version, 2);
    assert.equal((await (await call("GET", "/api/rubrics")).json())[0].criteria[0].weight, 4);
    const bad = await call("PUT", "/api/rubrics/EMG-short", { passScore: 9 });
    assert.equal(bad.status, 409);
    assert.match((await bad.json()).message, /pass mark/);
    // an unknown file is refused, a real one is removed
    assert.equal((await call("POST", "/api/rubrics/proposals/dismiss", { file: "x.md" })).status, 404);
    const pdir = path.join(studio.config.libraryDir, "rubrics", "proposals");
    mkdirSync(pdir, { recursive: true });
    writeFileSync(path.join(pdir, "2026-12-05-a.md"), "# Weigh payoff more\n");
    assert.equal((await (await call("GET", "/api/taste")).json()).proposals.length, 1);
    assert.equal((await call("POST", "/api/rubrics/proposals/dismiss", { file: "2026-12-05-a.md" })).status, 200);
    assert.equal((await (await call("GET", "/api/taste")).json()).proposals.length, 0);
  });

  it("status lists the setup checklist and the local model", async () => {
    const s = await (await call("GET", "/api/status")).json();
    assert.ok(s.checks.some((c: any) => c.id === "ffmpeg"));
    assert.equal(s.antro.connected, false);
    assert.equal(s.ollama.installed, true);
  });
});

describe("local model helper", () => {
  it("cleans suggested tags", async () => {
    const r = await suggestTags({ status: async () => ({} as any), generate: async () => '{"tags":["Synth"," chill ","a","b","c","d","e"],"description":"x"}' }, { title: "t", kind: "music" });
    assert.deepEqual(r.tags, ["synth", "chill", "a", "b", "c", "d"]);
  });
  it("survives junk and reports a missing Ollama", async () => {
    assert.deepEqual(await suggestTags({ status: async () => ({} as any), generate: async () => "nope" }, { title: "t", kind: "music" }), { tags: [], description: "" });
    const down = new Ollama("http://127.0.0.1:9", "gemma2:9b");
    assert.equal((await down.status()).running, false);
  });
});
