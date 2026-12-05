import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { RenderJobs } from "../src/ui/render-jobs.js";
import { saveUpload, UploadError } from "../src/ui/upload.js";

const chunks = async function* (...parts: string[]) { for (const p of parts) yield Buffer.from(p); };

describe("render jobs", () => {
  it("tracks progress, finishes, and refuses a second run of the same video", async () => {
    const release: Record<string, () => void> = {};
    let report!: (f: number) => void;
    const jobs = new RenderJobs((id, _q, onProgress) => { if (id === "a") report = onProgress; return new Promise((r) => (release[id] = () => r({ file: "p.mp4", report: { pass: true } }))); });
    assert.equal(jobs.get("a").state, "idle");
    assert.equal(jobs.start("a", "preview").state, "running");
    report(0.4);
    assert.equal(jobs.get("a").fraction, 0.4);
    report(7);
    assert.equal(jobs.get("a").fraction, 1);
    assert.throws(() => jobs.start("a", "final"), (e: any) => e.code === "busy");
    assert.equal(jobs.start("b", "preview").state, "running");
    release.a();
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual([jobs.get("a").state, jobs.get("a").file, jobs.get("a").pass], ["done", "p.mp4", true]);
  });
  it("reports a failed render", async () => {
    const jobs = new RenderJobs(async () => { throw new Error("checks failed: x"); });
    jobs.start("a", "final");
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual([jobs.get("a").state, jobs.get("a").error], ["failed", "checks failed: x"]);
    assert.equal(jobs.start("a", "final").state, "running"); // can retry after a failure
  });
});

describe("upload saver", () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), "studio-up-"));
  it("keeps the file under a safe, unused name", async () => {
    const d = dir();
    const a = await saveUpload(chunks("ab", "cd"), d, "..\..\evil/ my song?.mp3", 100);
    assert.equal(path.dirname(a), d);
    assert.equal(path.basename(a), "my song_.mp3");
    assert.equal(readFileSync(a, "utf8"), "abcd");
    const b = await saveUpload(chunks("x"), d, "my song_.mp3", 100);
    assert.equal(path.basename(b), "my song_ (2).mp3");
  });
  it("rejects empty, oversize and nameless uploads and leaves nothing behind", async () => {
    const d = dir();
    await assert.rejects(saveUpload(chunks(), d, "a.mp3", 10), (e: any) => e instanceof UploadError && e.status === 400);
    await assert.rejects(saveUpload(chunks("0123456789ab"), d, "big.mp3", 10), (e: any) => e instanceof UploadError && e.status === 413);
    await assert.rejects(saveUpload(chunks("x"), d, "..", 10), (e: any) => e.status === 400);
    assert.equal(existsSync(path.join(d, "a.mp3")) || existsSync(path.join(d, "big.mp3")), false);
  });
});
