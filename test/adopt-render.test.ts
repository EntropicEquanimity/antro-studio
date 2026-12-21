import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { StudioApi } from "../src/api/api.js";
import { compose } from "../src/app/compose.js";
import { loadConfig } from "../src/config/config.js";
import type { Probe, Prober } from "../src/library/types.js";
import { Production } from "../src/production/production.js";
import type { Renderer } from "../src/render/renderer.js";
import { frameTimes } from "../src/taste/pack.js";
import type { Transcriber } from "../src/transcribe/transcriber.js";

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const repo = path.resolve(import.meta.dirname, "..");
const lib = path.join(repo, "library");

const PASS_PROBE: Probe = {
  durationMs: 12_000,
  width: 1080,
  height: 1920,
  fps: 30,
  loudnessLufs: -14,
  truePeakDb: -1.5,
};

const FAIL_PROBE: Probe = {
  durationMs: 12_000,
  width: 1080,
  height: 1920,
  fps: 30,
  loudnessLufs: -5,
  truePeakDb: 1.0,
};

function studio(probe: Probe = PASS_PROBE, iso = "2026-12-20T10:00:00Z") {
  const home = mkdtempSync(path.join(tmpdir(), "studio-adopt-"));
  cpSync(path.join(repo, "studio.yaml"), path.join(home, "studio.yaml"));
  for (const d of ["formats", "styles", "rubrics"]) {
    cpSync(path.join(lib, d), path.join(home, "library", d), { recursive: true });
  }
  let now = Date.parse(iso);
  const clock = { now: () => new Date((now += 1000)) };
  const cfg = loadConfig(home);
  cfg.brands.EMG.gates = { review: "pause" };
  const s = compose(cfg, clock);
  const fakeProber: Prober = {
    async probe() {
      return probe;
    },
  };
  const fakeRenderer: Renderer = {
    name: "fake",
    async render() {
      throw new Error("renderer should not be called");
    },
  };
  const fakeTranscriber: Transcriber = {
    name: "fake",
    async transcribe() {
      return [];
    },
  };
  s.production = new Production(
    s.config.projectsDir,
    s.config.libraryDir,
    s.projects,
    s.library,
    fakeProber,
    fakeTranscriber,
    fakeRenderer,
    s.config.ffmpeg,
  );
  return { s, home };
}

test("adoptRender copies the mp4, writes preview.source.json and preview.script.md, and rejects bad files", async () => {
  const { s, home } = studio();
  try {
    const agent = new StudioApi(s, "agent:editor");
    const { project } = await agent.projectNew({ title: "External edit", brand: "EMG", format: "short" });
    const id = project.id;
    const folder = s.projects.folder(id);

    const badExt = path.join(home, "clip.mov");
    writeFileSync(badExt, "not-mp4");
    await assert.rejects(agent.adoptRender(id, badExt), (e: any) => e.code === "bad_file");
    await assert.rejects(agent.adoptRender(id, path.join(home, "missing.mp4")), (e: any) => e.code === "bad_file");

    const ext = path.join(home, "remotion-cut.mp4");
    writeFileSync(ext, "mp4-v1");

    const res = await agent.adoptRender(id, ext, { script: "Spoken words in Remotion." });
    const expectedDest = path.join(folder, "renders", "preview.mp4");
    assert.equal(res.file, expectedDest);
    assert.equal(readFileSync(expectedDest, "utf8"), "mp4-v1");

    const source = JSON.parse(readFileSync(path.join(folder, "renders", "preview.source.json"), "utf8"));
    assert.equal(source.from, path.resolve(ext));
    assert.equal(source.by, "agent:editor");
    assert.equal(source.script, true);
    assert.match(source.at, /^\d{4}-\d{2}-\d{2}T/);

    assert.equal(readFileSync(path.join(folder, "renders", "preview.script.md"), "utf8"), "Spoken words in Remotion.");
    assert.equal(await s.production.adoptedPreview(id), true);

    const view = await agent.projectStatus(id);
    assert.ok(view.project.events.some((e) => e.actor === "agent:editor" && e.verb === "adopted a preview" && e.note === "remotion-cut.mp4"));

    // Overwriting without script clears preview.script.md and sets script: false.
    writeFileSync(ext, "mp4-v2");
    await agent.adoptRender(id, ext);
    assert.equal(readFileSync(expectedDest, "utf8"), "mp4-v2");
    const source2 = JSON.parse(readFileSync(path.join(folder, "renders", "preview.source.json"), "utf8"));
    assert.equal(source2.script, false);
    assert.equal(existsSync(path.join(folder, "renders", "preview.script.md")), false);
  } finally {
    s.close();
  }
});

test("checks run without a timeline for an adopted preview and include the skipped-timeline info result", async () => {
  const { s, home } = studio(PASS_PROBE);
  try {
    const agent = new StudioApi(s, "agent:editor");
    const { project } = await agent.projectNew({ title: "No timeline", brand: "EMG", format: "short" });
    const id = project.id;

    // Normal project without timeline still throws.
    await assert.rejects(agent.check(id), /no timeline/);

    const ext = path.join(home, "out.mp4");
    writeFileSync(ext, "mp4");
    const adopted = await agent.adoptRender(id, ext);
    assert.equal(adopted.report.pass, true);
    assert.equal(adopted.report.quality, "preview");

    const skipped = adopted.report.results.find((r) => /timeline/i.test(r.id) || /timeline.*skipped/i.test(r.message));
    assert.ok(skipped, "expected a non-blocking skipped-timeline info result");
    assert.equal(skipped.pass, true);
    assert.equal(skipped.severity, "warn");
    assert.ok(adopted.report.results.some((r) => r.id === "loudness" && r.pass));

    // Re-running studio check without timeline.json also succeeds and keeps the skipped info.
    const rechecked = await agent.check(id);
    assert.equal(rechecked.pass, true);
    assert.equal(rechecked.quality, "preview");
    assert.ok(rechecked.results.some((r) => r.pass && /timeline.*skipped/i.test(r.message)));
    assert.ok(rechecked.results.some((r) => r.id === "loudness" && r.pass));
  } finally {
    s.close();
  }
});

test("passing adopt at Preview advances to Review; adopt elsewhere or failing checks do not advance", async () => {
  const { s, home } = studio(PASS_PROBE);
  try {
    const agent = new StudioApi(s, "agent:editor");
    const ext = path.join(home, "cut.mp4");
    writeFileSync(ext, "mp4");

    // Project at Preview (active): passing adopt advances to Review.
    const p1 = (await agent.projectNew({ title: "At preview", brand: "EMG", format: "short" })).project.id;
    for (let k = 0; k < 6; k++) await agent.advance(p1); // ideate -> brief -> research -> script -> record -> assemble -> preview
    assert.equal((await agent.projectStatus(p1)).stage?.name, "preview");

    const r1 = await agent.adoptRender(p1, ext);
    assert.equal(r1.report.pass, true);
    const after1 = await agent.projectStatus(p1);
    assert.equal(after1.stage?.name, "review");
    assert.ok(
      after1.project.events.some(
        (e) => e.actor === "studio" && e.verb === "stage_done" && e.stage === "preview" && e.note === "external preview adopted and checks passed",
      ),
    );

    // Project at Script (not Preview): passing adopt does not advance.
    const p2 = (await agent.projectNew({ title: "At script", brand: "EMG", format: "short" })).project.id;
    for (let k = 0; k < 3; k++) await agent.advance(p2); // ideate -> brief -> research -> script
    assert.equal((await agent.projectStatus(p2)).stage?.name, "script");
    await agent.adoptRender(p2, ext);
    assert.equal((await agent.projectStatus(p2)).stage?.name, "script");
  } finally {
    s.close();
  }

  // Project at Preview with failing output checks: does not advance.
  const fail = studio(FAIL_PROBE);
  try {
    const agent = new StudioApi(fail.s, "agent:editor");
    const ext = path.join(fail.home, "loud.mp4");
    writeFileSync(ext, "mp4");
    const p3 = (await agent.projectNew({ title: "Too loud", brand: "EMG", format: "short" })).project.id;
    for (let k = 0; k < 6; k++) await agent.advance(p3);
    assert.equal((await agent.projectStatus(p3)).stage?.name, "preview");

    const r3 = await agent.adoptRender(p3, ext);
    assert.equal(r3.report.pass, false);
    assert.equal((await agent.projectStatus(p3)).stage?.name, "preview");
  } finally {
    fail.s.close();
  }
});

test("review pack still throws no timeline for a normal project without timeline.json", async () => {
  const { s } = studio();
  try {
    const agent = new StudioApi(s, "agent:editor");
    const { project } = await agent.projectNew({ title: "Normal", brand: "EMG", format: "short" });
    const folder = s.projects.folder(project.id);
    writeFileSync(path.join(folder, "renders", "preview.mp4"), "not-adopted");
    await assert.rejects(agent.reviewPack(project.id), /no timeline/);
  } finally {
    s.close();
  }
});

test("frameTimes without a timeline samples every ~1.5 s only", () => {
  assert.deepEqual(frameTimes({ durationMs: 4000 }), [0.2, 1.5, 3]);
});

test("review pack builds without a timeline for an adopted preview and uses preview.script.md", { skip: !hasFfmpeg() && "ffmpeg not installed" }, async () => {
  const { s, home } = studio(PASS_PROBE);
  try {
    const agent = new StudioApi(s, "agent:editor");
    const { project } = await agent.projectNew({ title: "Adopted pack", brand: "EMG", format: "short" });
    const id = project.id;

    await agent.docWrite(id, "script", "Original script.md words.");

    const ext = path.join(home, "remotion.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=270x480:rate=30:duration=4",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
      "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", ext,
    ]);

    await agent.adoptRender(id, ext, { script: "Words actually spoken in the external edit." });
    assert.equal(existsSync(path.join(s.projects.folder(id), "timeline.json")), false);

    const pack = await agent.reviewPack(id);
    assert.deepEqual(pack.frames.map((f) => f.atS), [0.2, 1.5, 3]);
    assert.ok(pack.frames.every((f) => f.shows === ""));
    for (const f of ["contact-sheet.jpg", "pack.json", pack.frames[0].file]) {
      assert.ok(existsSync(path.join(pack.dir, f)), f);
    }
    assert.ok(pack.audio.rmsDb.length >= 7);

    const md = readFileSync(pack.index, "utf8");
    assert.match(md, /No studio timeline: this preview was rendered outside the studio \(see renders\/preview\.source\.json\)\./);
    assert.match(md, /Words actually spoken in the external edit\./);
    assert.doesNotMatch(md, /Original script\.md words\./);
    assert.match(md, /^- 0\.2 s `frame-000\.2s\.jpg`$/m);
    assert.match(md, /## Hard checks/);
    assert.match(md, /## Rubric/);
    assert.match(md, /## Audio/);

    // Without preview.script.md, reviewPack falls back to script.md.
    await agent.adoptRender(id, ext);
    const pack2 = await agent.reviewPack(id);
    const md2 = readFileSync(pack2.index, "utf8");
    assert.match(md2, /Original script\.md words\./);
  } finally {
    s.close();
  }
});
