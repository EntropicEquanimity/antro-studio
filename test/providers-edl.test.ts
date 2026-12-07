import assert from "node:assert/strict";
import test from "node:test";
import { exportTimelineToEdl, msToTimecode } from "../src/storyboard/edl.js";
import type { Timeline } from "../src/timeline/types.js";

test("msToTimecode formats non-drop-frame SMPTE timecodes at 30fps", () => {
  assert.equal(msToTimecode(0, 30), "00:00:00:00");
  assert.equal(msToTimecode(1500, 30), "00:00:01:15");
  assert.equal(msToTimecode(65_000, 30), "00:01:05:00");
});

test("exportTimelineToEdl outputs valid CMX 3600 entries with SHOT_ID comments", () => {
  const tl: Timeline = {
    version: 1,
    project: "p_longform",
    format: "long",
    width: 1920,
    height: 1080,
    fps: 30,
    durationMs: 10_000,
    style: {
      name: "test",
      fontFamily: "Inter",
      fontWeight: 700,
      captionSizePx: 48,
      captionColor: "#fff",
      captionHighlight: "#ff0",
      captionStroke: "#000",
      captionY: 0.85,
      captionPageMs: 1000,
      captionUppercase: false,
      videoFit: "cover",
      background: "#000",
      musicVolume: 0.1,
      musicDuckVolume: 0.05,
      titleSizePx: 64,
    },
    video: [
      { shotId: "s01_sh01", src: "projects/p_longform/shots/s01_sh01/render.mp4", atMs: 0, durationMs: 4000, trimStartMs: 500 },
      { shotId: "s01_sh02", src: "projects/p_longform/shots/s01_sh02/render.mp4", atMs: 4000, durationMs: 6000, trimStartMs: 0 },
    ],
    voice: [],
    music: [],
    sfx: [],
    captions: [],
    overlays: [],
  };

  const edl = exportTimelineToEdl(tl, "My Long Video");
  assert.match(edl, /^TITLE: My Long Video/);
  assert.match(edl, /FCM: NON-DROP FRAME/);
  assert.match(edl, /001\s+s01_sh01 V\s+C\s+00:00:00:15 00:00:04:15 00:00:00:00 00:00:04:00/);
  assert.match(edl, /\* COMMENT: SHOT_ID=s01_sh01/);
  assert.match(edl, /002\s+s01_sh02 V\s+C\s+00:00:00:00 00:00:06:00 00:00:04:00 00:00:10:00/);
});
