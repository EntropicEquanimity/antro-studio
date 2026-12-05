import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildVideoJudgePrompt,
  judgeWithVideo,
  parseJudgeJson,
  type Runner,
  type VideoJudgeConfig,
} from "../src/taste/video-judge.js";

const VALID_REVIEW = {
  scores: [
    {
      criterion: "hook",
      score: 4,
      evidence: [{ atS: 0.8, note: "Clear opening visual and punchy line." }],
    },
  ],
  references: [{ id: "ref-1", comparison: "Matches pacing of ref-1." }],
  fixes: [{ priority: 1 as const, stage: "assemble" as const, atS: 3.0, fix: "Tighten pause before cut." }],
  verdict: "revise" as const,
  summary: "Strong opening, needs tighter pacing in the middle.",
};

describe("buildVideoJudgePrompt", () => {
  it("includes video path, pack index path, rubric name, and JSON shape keywords", () => {
    const prompt = buildVideoJudgePrompt({
      packIndex: "/proj/review/pack.md",
      video: "/proj/out/preview.mp4",
      rubricName: "antro-short",
    });

    assert.ok(prompt.includes("/proj/out/preview.mp4"));
    assert.ok(prompt.includes("/proj/review/pack.md"));
    assert.ok(prompt.includes("antro-short"));
    for (const key of [
      '"scores"',
      '"criterion"',
      '"score"',
      '"evidence"',
      '"atS"',
      '"note"',
      '"references"',
      '"comparison"',
      '"fixes"',
      '"priority"',
      '"stage"',
      '"fix"',
      '"verdict"',
      "pass|revise|ask_person",
      '"summary"',
    ]) {
      assert.ok(prompt.includes(key), `expected prompt to include ${key}`);
    }
  });
});

describe("parseJudgeJson", () => {
  it("parses clean JSON", () => {
    const parsed = parseJudgeJson(JSON.stringify(VALID_REVIEW));
    assert.deepEqual(parsed, VALID_REVIEW);
  });

  it("parses fenced JSON with chatter before and after", () => {
    const text = [
      "Sure, I watched the video and read the pack.",
      "```json",
      JSON.stringify(VALID_REVIEW, null, 2),
      "```",
      "Let me know if you want another round.",
    ].join("\n");

    const parsed = parseJudgeJson(text);
    assert.deepEqual(parsed, VALID_REVIEW);
  });

  it("parses JSON containing braces and escaped quotes inside strings", () => {
    const withBraces = {
      ...VALID_REVIEW,
      scores: [
        {
          criterion: "hook",
          score: 5,
          evidence: [{ atS: 1.5, note: 'Caption showed "{broken} }" and speaker said "hello } world".' }],
        },
      ],
      summary: "Good overall despite {stray} braces in transcript.",
    };

    const parsed = parseJudgeJson(`Review:\n${JSON.stringify(withBraces)}\nDone.`);
    assert.deepEqual(parsed, withBraces);
  });

  it("defaults missing fixes to an empty array and allows omitted references", () => {
    const minimal = {
      scores: [{ criterion: "hook", score: 5, evidence: [{ note: "Looks solid." }] }],
      verdict: "pass",
      summary: "Ready to ship.",
    };

    const parsed = parseJudgeJson(JSON.stringify(minimal));
    assert.deepEqual(parsed, {
      scores: [{ criterion: "hook", score: 5, evidence: [{ note: "Looks solid." }] }],
      fixes: [],
      verdict: "pass",
      summary: "Ready to ship.",
    });
  });

  it("rejects missing verdict", () => {
    const { verdict: _omitted, ...noVerdict } = VALID_REVIEW;
    assert.throws(() => parseJudgeJson(JSON.stringify(noVerdict)), /verdict/i);
  });

  it("rejects bad stage", () => {
    const badStage = {
      ...VALID_REVIEW,
      fixes: [{ priority: 1, stage: "colorgrade", fix: "Boost contrast." }],
    };
    assert.throws(() => parseJudgeJson(JSON.stringify(badStage)), /stage/i);
  });

  it("rejects empty evidence note", () => {
    const emptyNote = {
      ...VALID_REVIEW,
      scores: [{ criterion: "hook", score: 4, evidence: [{ atS: 1.0, note: "   " }] }],
    };
    assert.throws(() => parseJudgeJson(JSON.stringify(emptyNote)), /note/i);
  });

  it("rejects non-JSON text", () => {
    assert.throws(() => parseJudgeJson("I liked the video a lot!"), /JSON/i);
  });
});

describe("judgeWithVideo", () => {
  const cfg: VideoJudgeConfig = {
    bin: "agy",
    model: "gemini-2.5-pro",
    timeoutMs: 90_000,
  };
  const input = {
    packIndex: "/proj/pack.md",
    video: "/proj/preview.mp4",
    rubricName: "antro-short",
    cwd: "/proj",
  };

  it("passes the right bin, args, cwd, and timeout on happy path", async () => {
    const calls: { bin: string; args: string[]; o: { cwd: string; timeoutMs: number } }[] = [];
    const runner: Runner = async (bin, args, o) => {
      calls.push({ bin, args, o });
      return { stdout: JSON.stringify(VALID_REVIEW) };
    };

    const result = await judgeWithVideo(cfg, input, runner);

    assert.deepEqual(result, VALID_REVIEW);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, "agy");
    assert.equal(calls[0].args[0], "-p");
    assert.ok(calls[0].args[1].includes(input.video));
    assert.ok(calls[0].args[1].includes(input.packIndex));
    assert.equal(calls[0].args[2], "--model");
    assert.equal(calls[0].args[3], "gemini-2.5-pro");
    assert.deepEqual(calls[0].o, { cwd: "/proj", timeoutMs: 90_000 });
  });

  it("retries once after junk output and succeeds, mentioning the parse problem in the second prompt", async () => {
    const prompts: string[] = [];
    let attempt = 0;
    const runner: Runner = async (_bin, args) => {
      prompts.push(args[1]);
      attempt++;
      if (attempt === 1) {
        return { stdout: "Sorry, here are my thoughts in plain prose." };
      }
      return { stdout: JSON.stringify(VALID_REVIEW) };
    };

    const result = await judgeWithVideo(cfg, input, runner);

    assert.deepEqual(result, VALID_REVIEW);
    assert.equal(prompts.length, 2);
    assert.ok(prompts[1].startsWith(prompts[0]));
    assert.match(prompts[1], /not valid JSON/i);
    assert.match(prompts[1], /no JSON object found/i);
  });

  it("gives up after two junk answers with the required error message", async () => {
    let calls = 0;
    const runner: Runner = async () => {
      calls++;
      return { stdout: JSON.stringify({ ...VALID_REVIEW, verdict: "maybe" }) };
    };

    await assert.rejects(
      () => judgeWithVideo(cfg, input, runner),
      /the video judge did not return a usable review: .*verdict/i,
    );
    assert.equal(calls, 2);
  });

  it("propagates runner errors without retrying", async () => {
    let calls = 0;
    const runner: Runner = async () => {
      calls++;
      throw new Error("Antigravity (agy) is not installed or not on PATH");
    };

    await assert.rejects(
      () => judgeWithVideo(cfg, input, runner),
      /Antigravity \(agy\) is not installed or not on PATH/,
    );
    assert.equal(calls, 1);
  });
});
