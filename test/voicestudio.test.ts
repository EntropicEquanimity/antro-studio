import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose, type Studio } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { NarratorStore } from "../src/voice/narrators.js";
import { VoiceStudioClient } from "../src/voice/voicestudio.js";
import type { VoiceProcs } from "../src/voice/voicestudio-proc.js";
import { startUi, type UiServer } from "../src/ui/server.js";
import { loadWebAssets } from "../src/ui/assets.js";

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

/** A tiny WAV-looking body for client tests (RIFF header plus bytes). */
const fakeWav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(200, 1)]);

/** A fake VoiceStudio: remembers what it was sent and speaks a tone per voice (when ffmpeg exists), or a stub. */
function fakeServer(o: { wavFor?: (profile: string) => Buffer; delayMs?: number; failText?: string } = {}) {
  const seen = { profiles: [] as { id: string; body: string }[], speech: [] as any[], deleted: [] as string[], health: 0 };
  let next = 1;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const json = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.method === "GET" && req.url === "/health") { seen.health++; return json(200, { status: "ok" }); }
      if (req.method === "GET" && req.url === "/profiles") return json(200, seen.profiles.map((p) => ({ id: p.id, name: "n", language: "English" })));
      if (req.method === "POST" && req.url === "/profiles") {
        const id = `prof-${next++}`;
        seen.profiles.push({ id, body: body.toString("latin1") });
        return json(200, { id, name: "n" });
      }
      if (req.method === "DELETE" && req.url?.startsWith("/profiles/")) { seen.deleted.push(req.url.slice(10)); return json(200, { ok: true }); }
      if (req.method === "POST" && req.url === "/v1/audio/speech") {
        const j = JSON.parse(body.toString("utf8"));
        seen.speech.push(j);
        if (o.failText && j.input === o.failText) return json(500, { detail: "engine crashed" });
        setTimeout(() => { res.writeHead(200, { "content-type": "audio/wav" }); res.end((o.wavFor ?? (() => fakeWav))(j.voice)); }, o.delayMs ?? 0);
        return;
      }
      json(404, { detail: "nope" });
    });
  });
  return new Promise<{ url: string; seen: typeof seen; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) })));
}

const tone = (dir: string, name: string, hz: number) => {
  const f = path.join(dir, name);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=f=${hz}:d=1:r=48000`, "-ac", "1", "-c:a", "pcm_s16le", f]);
  return f;
};

describe("VoiceStudio client", () => {
  it("health, profiles, clone, speak and delete talk to the server", async () => {
    const fake = await fakeServer();
    try {
      const c = new VoiceStudioClient({ url: fake.url, model: "voxcpm2" });
      assert.deepEqual(await c.health(), { status: "ok" });
      const ref = path.join(mkdtempSync(path.join(tmpdir(), "studio-vs-")), "ref.wav");
      writeFileSync(ref, fakeWav);
      const p = await c.createClone({ name: "Me", language: "English", refText: "Hello there.", refFile: ref });
      assert.equal(p.id, "prof-1");
      const sent = fake.seen.profiles[0].body;
      assert.match(sent, /name="ref_text"[\s\S]*Hello there\./);
      assert.match(sent, /name="kind"[\s\S]*clone/);
      assert.match(sent, /name="ref_audio"; filename="ref\.wav"/);
      assert.equal((await c.listProfiles())[0].id, "prof-1");
      const wav = await c.speak({ text: "Say this.", profileId: "prof-1" });
      assert.equal(wav.toString("ascii", 0, 4), "RIFF");
      assert.deepEqual(fake.seen.speech[0], { model: "voxcpm2", input: "Say this.", voice: "prof-1", response_format: "wav" });
      await c.deleteProfile("prof-1");
      assert.deepEqual(fake.seen.deleted, ["prof-1"]);
      await assert.rejects(c.speak({ text: "x".repeat(4097), profileId: "p" }), /too long/);
    } finally {
      await fake.close();
    }
  });

  it("says plainly when VoiceStudio is not running, starting, or refuses", async () => {
    const fake = await fakeServer();
    const dead = fake.url;
    await fake.close();
    await assert.rejects(new VoiceStudioClient({ url: dead, model: "m" }).health(), /VoiceStudio is not running\. Press Start VoiceStudio/);
    const starting = new VoiceStudioClient({ url: "http://x", model: "m", fetch: async () => new Response(JSON.stringify({ status: "starting" }), { status: 503 }) });
    await assert.rejects(starting.health(), /still starting up/);
    const odd = new VoiceStudioClient({ url: "http://x", model: "m", fetch: async () => new Response(JSON.stringify({ detail: "bad voice" }), { status: 422 }) });
    await assert.rejects(odd.speak({ text: "Hi.", profileId: "p" }), /bad voice/);
  });
});

describe("narrator store", () => {
  it("adds, lists, defaults and removes narrators with unique ids", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "studio-narr-"));
    const s = new NarratorStore({ libraryDir: dir, now: () => new Date("2026-12-10T00:00:00Z") });
    assert.deepEqual(await s.list(), { narrators: [] });
    const a = await s.add({ name: "My Voice", profileId: "p1", language: "English" });
    const b = await s.add({ name: "My voice", profileId: "p2", language: "English" });
    assert.equal(a.id, "my-voice");
    assert.equal(b.id, "my-voice-2");
    await s.setDefault("my-voice-2");
    assert.equal((await new NarratorStore({ libraryDir: dir }).list()).defaultId, "my-voice-2", "saved to disk");
    assert.equal((await s.get("My Voice")).profileId, "p1");
    await s.remove("my-voice-2");
    assert.equal((await s.list()).defaultId, undefined);
    await assert.rejects(s.setDefault("nobody"), /no narrator/);
    assert.equal((await s.list()).narrators.length, 1);
    assert.match(readFileSync(path.join(dir, "narrators", "narrators.json"), "utf8"), /"profileId": "p1"/);
  });
});

describe("narrators in a project", { skip: !hasFfmpeg }, () => {
  let studio: Studio, api: StudioApi, fake: Awaited<ReturnType<typeof fakeServer>>, id: string, dir: string;

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "studio-vsp-"));
    const wavs: Record<string, Buffer> = {};
    fake = await fakeServer({
      delayMs: 150,
      failText: "Three.",
      wavFor: (voice) => (wavs[voice] ??= readFileSync(tone(dir, `${voice}.wav`, voice === "prof-1" ? 440 : 880))),
    });
    writeFileSync(path.join(dir, "studio.yaml"), `port: 0\nantro: { url: http://127.0.0.1:9 }\nvoiceStudio: { url: ${fake.url} }\n`);
    studio = compose(loadConfig(dir));
    api = new StudioApi(studio, "person");
    id = (await api.projectNew({ title: "Narrated", brand: "EMG", format: "short" })).project.id;
    await api.docWrite(id, "script", "## Hook\nVO: One.\nVO: Two.\nVO: Three.\n");
  });
  after(async () => { studio.close(); await fake.close(); });

  it("clones a narrator from the person's own take, with the line's words", async () => {
    await api.voiceTakeAdd(id, 1, tone(dir, "mine.wav", 300));
    const n = await api.narratorClone(id, { name: "Me", line: 1, take: 1 });
    assert.equal(n.id, "me");
    assert.equal(n.profileId, "prof-1");
    assert.match(fake.seen.profiles[0].body, /name="ref_text"[\s\S]*One\./);
    assert.match(fake.seen.profiles[0].body, /name="language"[\s\S]*English/);
    await assert.rejects(api.narratorClone(id, { name: "X", line: 1, take: 9 }), /no take 9/);
    await assert.rejects(new StudioApi(studio, "agent:claude").narratorClone(id, { name: "X", line: 1, take: 1 }), /only the person/);
    await api.narratorDefault("me");
    assert.equal((await api.narratorList()).defaultId, "me");
  });

  it("synthesizes lines as picked takes, keeps finished ones when one fails, and switches narrators per line", async () => {
    await studio.narrators.add({ name: "Other", profileId: "prof-2", language: "English" });
    const r = await api.voiceSynthesize(id, { narrator: "me" });
    assert.deepEqual(r.done.map((d) => d.line), [1, 2]);
    assert.equal(r.failed.length, 1);
    assert.equal(r.failed[0].line, 3);
    assert.match(r.failed[0].error, /engine crashed/);
    assert.equal(r.state.lines[1].picked, 1);
    assert.equal(r.state.lines[2].takes.length, 0);
    assert.equal(r.state.lines[0].takes.length, 2, "line 1 keeps the person's own take and gets the new one");
    assert.equal(r.state.lines[0].picked, 2);

    const sw = await api.voiceSynthesize(id, { narrator: "other", lines: [2] });
    assert.deepEqual(sw.done, [{ line: 2, take: 2 }]);
    assert.equal(sw.state.lines[1].picked, 2);
    assert.equal(sw.state.lines[0].picked, 2, "other lines stay as they were");
    const used = fake.seen.speech.map((s) => `${s.input}:${s.voice}`);
    assert.deepEqual(used.slice(-1), ["Two.:prof-2"]);
    assert.ok(used.includes("One.:prof-1") && used.includes("Two.:prof-1"));

    const ev = (await studio.projects.get(id)).events.filter((e: any) => e.verb.startsWith("generated voiceover"));
    assert.deepEqual(ev.map((e: any) => e.verb), ["generated voiceover with Me", "generated voiceover with Other"]);
    await assert.rejects(api.voiceSynthesize(id, { narrator: "other", lines: [9] }), /no voiceover line 9/);
  });

  it("refuses to run twice at once for the same project", async () => {
    const first = api.voiceSynthesize(id, { narrator: "me", lines: [1] });
    await assert.rejects(api.voiceSynthesize(id, { narrator: "me", lines: [2] }), /already being generated/);
    await first;
    await api.voiceSynthesize(id, { narrator: "me", lines: [2] });
  });

  it("explains when VoiceStudio is not running and removes a narrator", async () => {
    const live = (await api.voiceStudioStatus());
    assert.equal(live.running, true);
    const down = compose(loadConfig(mkdtempSync(path.join(tmpdir(), "studio-vsd-"))));
    down.voiceStudio = new VoiceStudioClient({ url: "http://127.0.0.1:9", model: "voxcpm2" });
    const dapi = new StudioApi(down, "person");
    assert.equal((await dapi.voiceStudioStatus()).running, false);
    assert.match((await dapi.voiceStudioStatus()).message, /VoiceStudio is not running/);
    down.close();
    const r = await api.narratorRemove("other");
    assert.equal(r.removed.id, "other");
    assert.deepEqual(fake.seen.deleted, ["prof-2"]);
    assert.ok(!r.narrators.some((n) => n.id === "other"));
  });
});

describe("narrator routes", { skip: !hasFfmpeg }, () => {
  const TOKEN = "t0ken";
  let studio: Studio, ui: UiServer, fake: Awaited<ReturnType<typeof fakeServer>>, id: string, dir: string;
  const call = (m: string, p: string, body?: unknown) =>
    fetch(ui.url + p, { method: m, headers: { "content-type": "application/json", "x-studio-token": TOKEN }, body: body === undefined ? undefined : JSON.stringify(body) });

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "studio-vsui-"));
    fake = await fakeServer({ wavFor: () => readFileSync(tone(dir, "spoken.wav", 500)) });
    writeFileSync(path.join(dir, "studio.yaml"), `port: 0\nantro: { url: http://127.0.0.1:9 }\nvoiceStudio: { url: ${fake.url} }\n`);
    studio = compose(loadConfig(dir));
    const api = new StudioApi(studio, "person");
    id = (await api.projectNew({ title: "Routes", brand: "EMG", format: "short" })).project.id;
    await api.docWrite(id, "script", "## Hook\nVO: One.\nVO: Two.\n");
    await api.voiceTakeAdd(id, 1, tone(dir, "mine.wav", 300));
    ui = await startUi(studio, api, { port: 0, token: TOKEN, assets: await loadWebAssets() });
  });
  after(async () => { await ui.close(); studio.close(); await fake.close(); });

  it("reports status, makes a narrator only with consent, and synthesizes lines", async () => {
    assert.equal((await (await call("GET", "/api/voicestudio/status")).json()).running, true);
    assert.deepEqual((await (await call("GET", "/api/narrators")).json()).narrators, []);
    const noConsent = await call("POST", "/api/narrators/clone", { project: id, name: "Me", line: 1, take: 1 });
    assert.equal(noConsent.status, 400);
    assert.match((await noConsent.json()).message, /own voice/);
    const made = await call("POST", "/api/narrators/clone", { project: id, name: "Me", line: 1, take: 1, consent: true });
    assert.equal(made.status, 200);
    assert.equal((await made.json()).id, "me");
    assert.equal((await (await call("POST", "/api/narrators/default", { id: "me" })).json()).defaultId, "me");
    const r = await (await call("POST", `/api/projects/${id}/voice/synthesize`, { narrator: "me", lines: [2] })).json();
    assert.deepEqual(r.done.map((d: any) => d.line), [2]);
    assert.equal((await fetch(ui.url + "/api/narrators/remove", { method: "POST", body: "{}" })).status, 403);
    assert.equal((await call("POST", "/api/narrators/remove", { id: "me" })).status, 200);
  });
});

describe("start and stop VoiceStudio", () => {
  const fakeProcs = (listening: number[] = []) => {
    const calls = { spawned: [] as { script: string; dir: string; logFile: string }[], killed: [] as number[], ports: [] as number[] };
    const procs: VoiceProcs = {
      spawnStart: (o) => { calls.spawned.push(o); return 4242; },
      listeningPids: async (port) => { calls.ports.push(port); return listening; },
      killTree: async (pid) => { calls.killed.push(pid); },
    };
    return { calls, procs };
  };
  const make = (url: string, procs: VoiceProcs) => {
    const dir = mkdtempSync(path.join(tmpdir(), "studio-vsp2-"));
    writeFileSync(path.join(dir, "studio.yaml"), `port: 0
antro: { url: http://127.0.0.1:9 }
voiceStudio: { url: ${url}, dir: D:/VS }
`);
    const studio = compose(loadConfig(dir));
    return { studio, api: new StudioApi(studio, "person", procs) };
  };

  it("does not spawn when VoiceStudio is already healthy", async () => {
    const fake = await fakeServer();
    const { calls, procs } = fakeProcs();
    const { studio, api } = make(fake.url, procs);
    try {
      const r = await api.voiceStudioStart();
      assert.equal(r.running, true);
      assert.equal(r.starting, false);
      assert.equal(calls.spawned.length, 0);
    } finally { studio.close(); await fake.close(); }
  });

  it("spawns once when down, even if called twice quickly", async () => {
    const { calls, procs } = fakeProcs();
    const { studio, api } = make("http://127.0.0.1:9", procs);
    try {
      const [a, b] = await Promise.all([api.voiceStudioStart(), api.voiceStudioStart()]);
      assert.equal(calls.spawned.length, 1);
      assert.equal(a.starting && b.starting, true);
      assert.equal(a.message, "Starting VoiceStudio. The first start takes about a minute.");
      assert.equal(calls.spawned[0].dir, "D:/VS");
      assert.match(calls.spawned[0].script.replace(/\\/g, "/"), /tools\/voicestudio-start\.ps1$/);
      assert.match(calls.spawned[0].logFile.replace(/\\/g, "/"), /runtime\/voicestudio\.log$/);
      await api.voiceStudioStart();
      assert.equal(calls.spawned.length, 1, "still starting");
    } finally { studio.close(); }
  });

  it("stop kills the pid listening on the port and the one it spawned", async () => {
    const { calls, procs } = fakeProcs([777]);
    const { studio, api } = make("http://127.0.0.1:9", procs);
    try {
      await api.voiceStudioStart();
      const r = await api.voiceStudioStop();
      assert.equal(r.stopped, true);
      assert.deepEqual(calls.ports, [9]);
      assert.deepEqual([...calls.killed].sort(), [4242, 777]);
    } finally { studio.close(); }
  });

  it("stop with nothing listening says so and kills nothing", async () => {
    const { calls, procs } = fakeProcs([]);
    const { studio, api } = make("http://127.0.0.1:9", procs);
    try {
      const r = await api.voiceStudioStop();
      assert.deepEqual(r, { stopped: false, message: "VoiceStudio wasn't running." });
      assert.deepEqual(calls.killed, []);
    } finally { studio.close(); }
  });
});
