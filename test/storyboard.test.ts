import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addScreeningNote, compileStoryboardToTimeline, mergeShotOverride } from "../src/storyboard/compile.js";
import { createEmptyOverrides, StoryboardStore } from "../src/storyboard/store.js";
import type { Storyboard } from "../src/storyboard/types.js";
import type { FormatProfile } from "../src/styles/styles.js";
import type { RenderStyle } from "../src/timeline/types.js";

const longFormat: FormatProfile = {
  name: "long",
  width: 1920,
  height: 1080,
  fps: 30,
  minMs: 60_000,
  maxMs: 1_800_000,
  targetWpm: 150,
};

const style: RenderStyle = {
  name: "test",
  fontFamily: "Inter",
  fontWeight: 700,
  captionSizePx: 48,
  captionColor: "#ffffff",
  captionHighlight: "#ffd400",
  captionStroke: "#000000",
  captionY: 0.82,
  captionPageMs: 1200,
  captionUppercase: false,
  videoFit: "cover",
  background: "#000000",
  musicVolume: 0.15,
  musicDuckVolume: 0.05,
  titleSizePx: 72,
};

function sampleStoryboard(): Storyboard {
  return {
    version: 1,
    project: "p_demo",
    format: "long",
    aspectRatio: "16:9",
    characters: [
      {
        id: "hero",
        name: "Maya",
        description: "Indie game developer",
        traits: ["glasses", "green hoodie"],
        portraitSrc: "library/chars/maya.png",
      },
    ],
    scenes: [
      {
        id: "s01",
        title: "Opening Hook",
        shots: [
          {
            id: "s01_sh01",
            sceneId: "s01",
            order: 0,
            visualPrompt: "Maya at desk with dual monitors",
            characters: ["hero"],
            targetDurationMs: 5000,
            source: { kind: "generated", provider: "comfyui:wan", src: "projects/p_demo/shots/s01_sh01/v1.mp4" },
            status: "ready",
            audioSrc: "projects/p_demo/shots/s01_sh01/vo.wav",
            captions: [
              { text: "Hello", startMs: 200, endMs: 800, confidence: 0.99 },
              { text: " wrld", startMs: 850, endMs: 1500, confidence: 0.8 },
            ],
          },
          {
            id: "s01_sh02",
            sceneId: "s01",
            order: 1,
            visualPrompt: "3D engine architecture diagram",
            characters: [],
            targetDurationMs: 6000,
            source: { kind: "entro", provider: "entro", entroScene: "ArchExplainer", src: "projects/p_demo/shots/s01_sh02/v1.mp4" },
            status: "ready",
          },
          {
            id: "s01_sh03",
            sceneId: "s01",
            order: 2,
            visualPrompt: "Cutaway b-roll to be dropped",
            characters: [],
            targetDurationMs: 3000,
            source: { kind: "library", src: "library/broll/code.mp4" },
            status: "ready",
          },
        ],
      },
    ],
    updatedAt: "2026-12-07T00:00:00.000Z",
  };
}

test("compileStoryboardToTimeline applies non-destructive overrides and survives shot regeneration", () => {
  const sb = sampleStoryboard();
  let ov = createEmptyOverrides("p_demo", "2026-12-07T00:00:00.000Z");

  // Human edits: trim & shorten shot 1, fix typo in caption word 1, drop shot 3, pin screening note on shot 2.
  ov = mergeShotOverride(ov, "s01_sh01", { trimStartMs: 500, durationMs: 4000, captionPatch: { 1: " world" } }, "2026-12-07T00:01:00.000Z");
  ov = mergeShotOverride(ov, "s01_sh03", { disabled: true }, "2026-12-07T00:01:05.000Z");
  ov = addScreeningNote(
    ov,
    "s01_sh02",
    { id: "n1", atMs: 1200, bbox: [0.1, 0.2, 0.3, 0.2], text: "Label overlaps cube", author: "person", createdAt: "2026-12-07T00:01:10.000Z" },
    "2026-12-07T00:01:10.000Z",
  );

  // Agent regenerates shot 2 to v2.mp4 in storyboard.json — overrides.json is untouched.
  const regenSb: Storyboard = {
    ...sb,
    scenes: [
      {
        ...sb.scenes[0],
        shots: sb.scenes[0].shots.map((sh) =>
          sh.id === "s01_sh02" ? { ...sh, source: { ...sh.source, src: "projects/p_demo/shots/s01_sh02/v2.mp4" } } : sh,
        ),
      },
    ],
  };

  const tl = compileStoryboardToTimeline({ storyboard: regenSb, overrides: ov, format: longFormat, style });
  assert.equal(tl.width, 1920);
  assert.equal(tl.height, 1080);
  assert.equal(tl.video.length, 2); // shot 3 disabled
  assert.equal(tl.video[0].shotId, "s01_sh01");
  assert.equal(tl.video[0].trimStartMs, 500);
  assert.equal(tl.video[0].durationMs, 4000);
  assert.equal(tl.video[1].shotId, "s01_sh02");
  assert.equal(tl.video[1].src, "projects/p_demo/shots/s01_sh02/v2.mp4");
  assert.equal(tl.video[1].atMs, 4000);
  assert.equal(tl.durationMs, 10000);
  assert.equal(tl.captions.length, 2);
  assert.equal(tl.captions[1].text, " world");
  assert.equal(ov.shots["s01_sh02"].notes?.length, 1);
});

test("StoryboardStore persists storyboard.json, overrides.json, and isolated shot folders", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "antro-sb-"));
  try {
    const store = new StoryboardStore((id) => path.join(tmp, id));
    const sb = sampleStoryboard();
    await store.writeStoryboard("p_demo", sb);

    const loaded = await store.readStoryboard("p_demo");
    assert.equal(loaded?.scenes[0].shots.length, 3);

    const shotStat = await fs.stat(store.shotDir("p_demo", "s01_sh02"));
    assert.equal(shotStat.isDirectory(), true);

    const ov = mergeShotOverride(createEmptyOverrides("p_demo", "2026-12-07T00:00:00.000Z"), "s01_sh01", { voiceVolume: 0.8 }, "2026-12-07T00:02:00.000Z");
    await store.writeOverrides("p_demo", ov);
    const loadedOv = await store.readOverrides("p_demo", "2026-12-07T00:03:00.000Z");
    assert.equal(loadedOv.shots["s01_sh01"].voiceVolume, 0.8);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
