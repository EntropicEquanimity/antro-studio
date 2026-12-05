import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose, type Studio } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { startUi, type UiServer } from "../src/ui/server.js";
import { loadWebAssets } from "../src/ui/assets.js";

describe("library pictures, style groups and taste overview", () => {
  let studio: Studio, api: StudioApi, ui: UiServer, home: string, wav: string, clip: string;
  const TOKEN = "tok";
  before(async () => {
    home = mkdtempSync(path.join(tmpdir(), "studio-visual-"));
    writeFileSync(path.join(home, "studio.yaml"), "port: 0\nantro: { url: http://127.0.0.1:9 }\n");
    studio = compose(loadConfig(home));
    api = new StudioApi(studio, "person");
    const src = mkdtempSync(path.join(tmpdir(), "studio-visual-src-"));
    wav = path.join(src, "beep.wav");
    clip = path.join(src, "clip.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", wav]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x284:rate=10:duration=2", "-pix_fmt", "yuv420p", clip]);
    const llm = { status: async () => ({ running: true, model: "m", installed: true, models: ["m"] }), generate: async () => "{}" };
    ui = await startUi(studio, api, { port: 0, token: TOKEN, llm, assets: await loadWebAssets() });
  });
  after(async () => { await ui.close(); studio.close(); });

  it("draws a waveform for audio and a real frame for footage, cached", async () => {
    const out = await api.libAdd([wav, clip], {});
    const assets = out.map((o: any) => o.asset).filter(Boolean);
    assert.equal(assets.length, 2);
    const audio = await api.libVisual(assets.find((a: any) => a.file.endsWith(".wav")).id, 32);
    assert.equal(audio.peaks?.length, 32);
    assert.ok(audio.peaks!.every((p) => p >= 0 && p <= 1) && audio.peaks!.some((p) => p > 0.1));
    const video = await api.libVisual(assets.find((a: any) => a.file.endsWith(".mp4")).id);
    assert.ok(video.thumb && existsSync(path.join(studio.config.libraryDir, video.thumb)));
    const res = await fetch(`${ui.url}/api/library/${video.id}/visual`, { headers: { "x-studio-token": TOKEN } });
    assert.equal((await res.json()).thumb, video.thumb);
    const img = await fetch(`${ui.url}/file/library/${video.thumb}`);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
  });

  it("groups references under their style and lists loose ones last", async () => {
    const lib = studio.library;
    const { asset: st } = await lib.putDocument({ kind: "style", slug: "demo", title: "Demo style", facets: { tone: ["funny"] } } as any);
    await lib.putDocument({ kind: "reference", slug: "one", title: "One", facets: { style: [st.id], pace: ["fast"] }, data: { media: ["references/one/a.jpg"], verdict: { rating: 4 } } } as any);
    await lib.putDocument({ kind: "reference", slug: "two", title: "Two", facets: { style: [st.id], pace: ["fast"] }, data: { media: ["references/two/a.jpg"], verdict: { rating: 2 } } } as any);
    await lib.putDocument({ kind: "reference", slug: "loose", title: "Loose", facets: {}, data: {} } as any);
    const g = await api.styleGroups();
    assert.equal(g.length, 2);
    assert.equal(g[0].id, st.id);
    assert.equal(g[0].count, 2);
    assert.equal(g[0].avgRating, 3);
    assert.deepEqual(g[0].facets, { tone: ["funny"] });
    assert.deepEqual(g[0].frames, ["references/one/a.jpg", "references/two/a.jpg"]);
    assert.equal(g[1].id, "");
    assert.equal(g[1].members[0].title, "Loose");
  });

  it("gives taste as numbers with an empty history", async () => {
    const t = await api.tasteOverview();
    assert.deepEqual(t.agreement, []);
    assert.deepEqual(t.picks, []);
    const web = await (await fetch(`${ui.url}/api/taste`, { headers: { "x-studio-token": TOKEN } })).json();
    assert.ok(Array.isArray(web.criteria) && Array.isArray(web.proposals));
  });
});
