import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose, type Studio } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { startUi, type UiServer } from "../src/ui/server.js";
import { loadWebAssets } from "../src/ui/assets.js";

describe("poster frames and the board", () => {
  let studio: Studio, api: StudioApi, id: string, folder: string, ui: UiServer;
  const TOKEN = "tok";
  before(async () => {
    const home = mkdtempSync(path.join(tmpdir(), "studio-poster-"));
    writeFileSync(path.join(home, "studio.yaml"), "port: 0\nantro: { url: http://127.0.0.1:9 }\n");
    studio = compose(loadConfig(home));
    api = new StudioApi(studio, "person");
    id = (await api.projectNew({ title: "Poster test", brand: "EMG", format: "short" })).project.id;
    folder = studio.projects.folder(id);
    const llm = { status: async () => ({ running: true, model: "m", installed: true, models: ["m"] }), generate: async () => "{}" };
    ui = await startUi(studio, api, { port: 0, token: TOKEN, llm, assets: await loadWebAssets() });
  });
  after(async () => { await ui.close(); studio.close(); });

  it("has no poster before there is a video, and the board still lists the video", async () => {
    assert.deepEqual(await api.poster(id), {});
    const b = await api.board();
    assert.equal(b.cards.length, 1);
    assert.equal(b.cards[0].poster, undefined);
    assert.ok(b.columns.length >= 8);
    assert.equal(b.cards[0].stage, "ideate");
  });

  it("makes a real frame from the video, reuses it, and remakes it when the video changes", async () => {
    mkdirSync(path.join(folder, "renders"), { recursive: true });
    const video = path.join(folder, "renders", "preview.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x284:rate=10:duration=3", "-pix_fmt", "yuv420p", video]);
    const p = await api.poster(id);
    assert.equal(p.file, "poster.jpg");
    assert.equal(p.source, "renders/preview.mp4");
    assert.ok(p.durationMs && p.durationMs >= 2900 && p.durationMs <= 3100);
    const made = statSync(path.join(folder, "poster.jpg")).mtimeMs;
    await api.poster(id);
    assert.equal(statSync(path.join(folder, "poster.jpg")).mtimeMs, made, "cached");
    const later = new Date(Date.now() + 5000);
    utimesSync(video, later, later);
    await api.poster(id);
    assert.ok(statSync(path.join(folder, "poster.jpg")).mtimeMs > made, "remade after the video changed");
  });

  it("the board carries the poster, the holder and the brand filter; the web server serves the picture", async () => {
    const b = await api.board();
    assert.equal(b.cards[0].poster, "poster.jpg");
    assert.ok(b.cards[0].durationMs);
    assert.equal((await api.board({ brand: "BLS" })).cards.length, 0);
    const web = await (await fetch(ui.url + "/api/board", { headers: { "x-studio-token": TOKEN } })).json();
    assert.equal(web.cards[0].id, id);
    const img = await fetch(`${ui.url}/file/project/${id}/poster.jpg`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.ok(existsSync(path.join(folder, "poster.jpg")));
  });

  it("marks who holds a video: the person while it waits, the person editing after take over", async () => {
    await api.takeOver(id);
    assert.equal((await api.board()).cards[0].holder, "person_editing");
    await api.handBack(id);
    assert.equal((await api.board()).cards[0].holder, "agent");
  });

  it("agents get the same poster and board through StudioApi", async () => {
    const agent = new StudioApi(studio, "agent:claude");
    assert.equal((await agent.poster(id)).file, "poster.jpg");
    assert.equal((await agent.board()).cards.length, 1);
  });
});
