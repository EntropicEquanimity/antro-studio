import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareTimeline } from "../src/ui/server.js";

const fake = (o: { timeline?: boolean; assemble: (n: number) => void; calls: string[] }) => {
  let n = 0;
  return {
    timelineGet: async () => { if (!o.timeline) throw new Error("no timeline yet"); return {}; },
    assemble: async () => { o.calls.push("assemble"); o.assemble(++n); },
    transcribe: async () => { o.calls.push("transcribe"); },
  } as any;
};

test("an existing timeline is left alone", async () => {
  const calls: string[] = [];
  await prepareTimeline(fake({ timeline: true, assemble: () => {}, calls }), "p");
  assert.deepEqual(calls, []);
});

test("a missing timeline is built, transcribing first when needed", async () => {
  const calls: string[] = [];
  await prepareTimeline(fake({ assemble: (n) => { if (n === 1) throw new Error("no transcript yet; run x"); }, calls }), "p");
  assert.deepEqual(calls, ["assemble", "transcribe", "assemble"]);
});

test("missing recordings give a plain message", async () => {
  const calls: string[] = [];
  await assert.rejects(prepareTimeline(fake({ assemble: () => { throw new Error("no voice file; add one with `studio media add`"); }, calls }), "p"), /Add your voice recording/);
});
