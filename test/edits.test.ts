import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose, type Studio } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import { applyOp, EditError } from "../src/timeline/ops.js";
import { captionLines } from "../src/timeline/cockpit.js";
import type { Timeline } from "../src/timeline/types.js";

const style: any = { name: "s", fontFamily: "Arial", fontWeight: 700, captionSizePx: 60, captionColor: "#fff", captionHighlight: "#ff0", captionStroke: "#000", captionY: 0.7, captionPageMs: 800, captionUppercase: false, videoFit: "cover", background: "#000", musicVolume: 0.2, musicDuckVolume: 0.1, titleSizePx: 80 };
const words = (ws: string[]) => ws.map((t, i) => ({ text: (i ? " " : "") + t, startMs: i * 400, endMs: i * 400 + 380, confidence: null }));
const base = (): Timeline => ({
  version: 1, project: "p", format: "short", width: 1080, height: 1920, fps: 30, durationMs: 9000, style,
  video: [0, 1, 2].map((i) => ({ src: "projects/p/media/raw/a.mp4", atMs: i * 3000, durationMs: 3000, trimStartMs: i * 1000 })),
  voice: [{ src: "projects/p/media/raw/voice.wav", atMs: 0, durationMs: 9000, trimStartMs: 0, volume: 1 }],
  music: [{ src: "library/m1.mp3", assetId: "m1", atMs: 0, durationMs: 9000, trimStartMs: 0, volume: 0.3, loop: true, fadeInMs: 0, fadeOutMs: 0, duck: true }],
  sfx: [{ src: "library/s1.wav", assetId: "s1", atMs: 3000, volume: 0.8 }, { src: "library/s1.wav", atMs: 6000, volume: 0.8 }],
  captions: words(["this", "game", "is", "cozy", "and", "fun"]), overlays: [],
});

describe("timeline edit ops", () => {
  it("drops, moves and trims shots and keeps them back to back", () => {
    const d = applyOp(base(), { op: "drop", shot: 1 }).timeline;
    assert.deepEqual(d.video.map((c) => c.atMs), [0, 3000]);
    assert.equal(d.durationMs, 6000);
    const m = applyOp(base(), { op: "move", shot: 2, to: 0 }).timeline;
    assert.deepEqual(m.video.map((c) => c.trimStartMs), [2000, 0, 1000]);
    assert.deepEqual(m.video.map((c) => c.atMs), [0, 3000, 6000]);
    const t = applyOp(base(), { op: "trim", shot: 0, durationMs: 2000, startMs: 500 }).timeline;
    assert.deepEqual(t.video.map((c) => c.atMs), [0, 2000, 5000]);
    assert.equal(t.durationMs, 8000);
    assert.equal(t.video[0].trimStartMs, 500);
  });
  it("does not change the timeline it was given, and refuses nonsense", () => {
    const b = base();
    applyOp(b, { op: "drop", shot: 0 });
    assert.equal(b.video.length, 3);
    assert.throws(() => applyOp(b, { op: "drop", shot: 9 }), EditError);
    assert.throws(() => applyOp(b, { op: "trim", shot: 0, durationMs: 10 }), EditError);
    assert.throws(() => applyOp(b, { op: "volume", lane: "music", index: 0, volume: 2 }), EditError);
    assert.throws(() => applyOp({ ...b, video: [b.video[0]] }, { op: "drop", shot: 0 }), EditError);
  });
  it("fixes caption text and timing", () => {
    const t = applyOp(base(), { op: "caption", from: 3, to: 5, text: "super cosy" }).timeline;
    assert.deepEqual(t.captions.map((w) => w.text), ["this", " game", " is", "super", " cosy"].map((x, i) => (i === 3 ? " super" : x)));
    assert.equal(t.captions.at(-1)!.endMs, base().captions[5].endMs);
    const s = applyOp(base(), { op: "caption", from: 0, to: 1, startMs: 1000 }).timeline;
    assert.equal(s.captions[0].startMs, 1000);
    assert.ok(s.captions[1].endMs > s.captions[0].endMs);
  });
  it("edits volume, sound effects and music", () => {
    let t = applyOp(base(), { op: "volume", lane: "music", index: 0, volume: 0.15 }).timeline;
    assert.equal(t.music[0].volume, 0.15);
    t = applyOp(t, { op: "sfxMove", index: 0, atMs: 4000 }).timeline;
    assert.equal(t.sfx[0].atMs, 4000);
    t = applyOp(t, { op: "sfxDelete", index: 1 }).timeline;
    assert.equal(t.sfx.length, 1);
    t = applyOp(t, { op: "musicSwap", index: 0, src: "library/m2.mp3", assetId: "m2" }).timeline;
    assert.equal(t.music[0].assetId, "m2");
  });
  it("groups caption words into lines", () => {
    const lines = captionLines({ captions: [...words(["a", "b", "c"]), { text: " d", startMs: 5000, endMs: 5300, confidence: null }] });
    assert.equal(lines.length, 2);
    assert.equal(lines[0].text, "a b c");
    assert.deepEqual([lines[1].from, lines[1].to], [3, 3]);
  });
});

describe("edits through StudioApi", () => {
  let studio: Studio, api: StudioApi, id: string, folder: string;
  before(async () => {
    const home = mkdtempSync(path.join(tmpdir(), "studio-edits-"));
    writeFileSync(path.join(home, "studio.yaml"), "port: 0\nantro: { url: http://127.0.0.1:9 }\n");
    studio = compose(loadConfig(home));
    api = new StudioApi(studio, "person");
    id = (await api.projectNew({ title: "Edit test", brand: "EMG", format: "short" })).project.id;
    folder = studio.projects.folder(id);
    mkdirSync(path.join(folder, "media", "raw"), { recursive: true });
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x284:rate=10:duration=9", "-pix_fmt", "yuv420p", path.join(folder, "media", "raw", "a.mp4")]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=9", path.join(folder, "media", "raw", "voice.wav")]);
    await api.timelinePut(id, { ...base(), project: id, video: base().video.map((c) => ({ ...c, src: `projects/${id}/media/raw/a.mp4` })), voice: [{ ...base().voice[0], src: `projects/${id}/media/raw/voice.wav` }], music: [], sfx: [] });
  });
  after(() => studio.close());

  it("shows shots with frames, a waveform and caption lines", async () => {
    const c = await api.cockpit(id);
    assert.equal(c.shots.length, 3);
    assert.ok(c.shots.every((s) => s.frame?.includes(`/file/project/${id}/cache/frames/`)));
    assert.ok(c.voice[0].peaks && c.voice[0].peaks.length === 240 && Math.max(...c.voice[0].peaks) > 0.1);
    assert.equal(c.captions.length, 1);
    assert.equal(c.shots[0].said, "this game is cozy and fun");
  });

  it("logs an edit as the person, undoes it, and pauses agents while taken over", async () => {
    await api.timelineEdit(id, { op: "drop", shot: 0 });
    assert.equal((await api.timelineGet(id)).video.length, 2);
    let c = await api.cockpit(id);
    assert.equal(c.canUndo, true);
    assert.equal(c.edits[0].actor, "person");
    const p = await api.projectStatus(id);
    assert.ok(p.project.events.some((e: any) => e.verb === "edited" && e.actor === "person" && e.note === "Dropped shot 1"));
    await api.timelineUndo(id);
    assert.equal((await api.timelineGet(id)).video.length, 3);
    assert.equal((await api.cockpit(id)).canUndo, false);
    await assert.rejects(() => api.timelineUndo(id), /nothing to undo/);

    await api.takeOver(id);
    const agent = new StudioApi(studio, "agent:claude");
    await assert.rejects(() => agent.timelineEdit(id, { op: "drop", shot: 0 }), /taken over/);
    await api.timelineEdit(id, { op: "move", shot: 0, to: 2 }); // the person still can
    await api.handBack(id);
    await agent.timelineEdit(id, { op: "volume", lane: "voice", index: 0, volume: 0.5 });
    assert.equal((await api.timelineGet(id)).voice[0].volume, 0.5);
    await assert.rejects(() => api.timelineEdit(id, { op: "drop", shot: 7 }), /no shot number 7/);
  });
});
