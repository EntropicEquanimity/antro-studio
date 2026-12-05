import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { JudgeInput, Verdict } from "./rubric.js";

const execFileAsync = promisify(execFile);

export interface VideoJudgeConfig {
  bin: string;
  model: string;
  timeoutMs: number;
}

export type Runner = (
  bin: string,
  args: string[],
  o: { cwd: string; timeoutMs: number },
) => Promise<{ stdout: string }>;

interface ExecFileError {
  code?: string | number | null;
  killed?: boolean;
  stderr?: string | Buffer;
  message?: string;
}

export const defaultRunner: Runner = async (bin, args, o) => {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      cwd: o.cwd,
      timeout: o.timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    });
    return { stdout };
  } catch (err: unknown) {
    const e: ExecFileError = typeof err === "object" && err !== null ? (err as ExecFileError) : {};
    if (e.code === "ENOENT") {
      throw new Error("Antigravity (agy) is not installed or not on PATH");
    }
    if (e.code === "ETIMEDOUT" || (e.killed === true && e.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")) {
      throw new Error("the video judge took too long");
    }
    const stderrText =
      typeof e.stderr === "string"
        ? e.stderr
        : Buffer.isBuffer(e.stderr)
          ? e.stderr.toString("utf8")
          : "";
    const firstStderrLine = stderrText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (firstStderrLine) {
      throw new Error(firstStderrLine);
    }
    const fallback =
      typeof e.message === "string"
        ? e.message
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find((line) => line.length > 0)
        : undefined;
    throw new Error(fallback ?? "the video judge failed");
  }
};

export function buildVideoJudgePrompt(i: {
  packIndex: string;
  video: string;
  rubricName: string;
}): string {
  return [
    "You are the judge. You did not make this edit.",
    `Open and WATCH the video file at ${i.video} (listen to the audio too).`,
    `Read the review pack index at ${i.packIndex} (it has the ${i.rubricName} rubric, script, transcript, checks, references, and lessons).`,
    `Score EVERY criterion in the ${i.rubricName} rubric from 1 to 5 as a whole number, with at least one evidence item giving a time in seconds and what you saw or heard.`,
    "List concrete fixes with priority 1 (most important) to 3, stage one of script|record|assemble, and an optional atS time in seconds.",
    "Give verdict pass only if the video really deserves it; otherwise use revise or ask_person.",
    "Reply with ONLY one JSON object, no markdown, in exactly this shape:",
    '{"scores":[{"criterion":"<id>","score":4,"evidence":[{"atS":1.2,"note":"..."}]}],"references":[{"id":"<ref id>","comparison":"..."}],"fixes":[{"priority":1,"stage":"assemble","atS":3.0,"fix":"..."}],"verdict":"pass|revise|ask_person","summary":"..."}',
  ].join("\n");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isVerdict(v: unknown): v is Verdict {
  return v === "pass" || v === "revise" || v === "ask_person";
}

function isStage(v: unknown): v is "script" | "record" | "assemble" {
  return v === "script" || v === "record" || v === "assemble";
}

function isPriority(v: unknown): v is 1 | 2 | 3 {
  return v === 1 || v === 2 || v === 3;
}

function extractFirstJsonObject(text: string): string {
  const start = text.indexOf("{");
  if (start === -1) {
    throw new Error("no JSON object found");
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  throw new Error("unterminated JSON object");
}

export function parseJudgeJson(text: string): JudgeInput {
  const rawJson = extractFirstJsonObject(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`invalid JSON: ${msg}`);
  }

  if (!isRecord(parsed)) {
    throw new Error("root value must be a JSON object");
  }

  if (!Array.isArray(parsed.scores) || parsed.scores.length === 0) {
    throw new Error("scores must be a non-empty array");
  }

  const scores: JudgeInput["scores"] = parsed.scores.map((item, idx) => {
    if (!isRecord(item)) {
      throw new Error(`scores[${idx}] must be an object`);
    }
    if (!isNonEmptyString(item.criterion)) {
      throw new Error(`scores[${idx}].criterion must be a non-empty string`);
    }
    if (!isFiniteNumber(item.score)) {
      throw new Error(`scores[${idx}].score must be a finite number`);
    }
    if (!Array.isArray(item.evidence)) {
      throw new Error(`scores[${idx}].evidence must be an array`);
    }
    const evidence = item.evidence.map((ev, evIdx) => {
      if (!isRecord(ev)) {
        throw new Error(`scores[${idx}].evidence[${evIdx}] must be an object`);
      }
      if (!isNonEmptyString(ev.note)) {
        throw new Error(`scores[${idx}].evidence[${evIdx}].note must be a non-empty string`);
      }
      if (ev.atS !== undefined && !isFiniteNumber(ev.atS)) {
        throw new Error(`scores[${idx}].evidence[${evIdx}].atS must be a finite number`);
      }
      return ev.atS !== undefined ? { atS: ev.atS, note: ev.note } : { note: ev.note };
    });
    return { criterion: item.criterion, score: item.score, evidence };
  });

  let references: JudgeInput["references"];
  if (parsed.references !== undefined) {
    if (!Array.isArray(parsed.references)) {
      throw new Error("references must be an array");
    }
    references = parsed.references.map((ref, idx) => {
      if (!isRecord(ref)) {
        throw new Error(`references[${idx}] must be an object`);
      }
      if (typeof ref.id !== "string") {
        throw new Error(`references[${idx}].id must be a string`);
      }
      if (typeof ref.comparison !== "string") {
        throw new Error(`references[${idx}].comparison must be a string`);
      }
      return { id: ref.id, comparison: ref.comparison };
    });
  }

  let fixes: JudgeInput["fixes"] = [];
  if (parsed.fixes !== undefined) {
    if (!Array.isArray(parsed.fixes)) {
      throw new Error("fixes must be an array");
    }
    fixes = parsed.fixes.map((fixItem, idx) => {
      if (!isRecord(fixItem)) {
        throw new Error(`fixes[${idx}] must be an object`);
      }
      if (!isPriority(fixItem.priority)) {
        throw new Error(`fixes[${idx}].priority must be 1, 2, or 3`);
      }
      if (!isStage(fixItem.stage)) {
        throw new Error(`fixes[${idx}].stage must be script, record, or assemble`);
      }
      if (!isNonEmptyString(fixItem.fix)) {
        throw new Error(`fixes[${idx}].fix must be a non-empty string`);
      }
      if (fixItem.atS !== undefined && !isFiniteNumber(fixItem.atS)) {
        throw new Error(`fixes[${idx}].atS must be a finite number`);
      }
      return fixItem.atS !== undefined
        ? { priority: fixItem.priority, stage: fixItem.stage, atS: fixItem.atS, fix: fixItem.fix }
        : { priority: fixItem.priority, stage: fixItem.stage, fix: fixItem.fix };
    });
  }

  if (!isVerdict(parsed.verdict)) {
    throw new Error("verdict must be pass, revise, or ask_person");
  }

  if (!isNonEmptyString(parsed.summary)) {
    throw new Error("summary must be a non-empty string");
  }

  return {
    scores,
    ...(references !== undefined ? { references } : {}),
    fixes,
    verdict: parsed.verdict,
    summary: parsed.summary,
  };
}

export async function judgeWithVideo(
  cfg: VideoJudgeConfig,
  i: { packIndex: string; video: string; rubricName: string; cwd: string },
  run: Runner = defaultRunner,
): Promise<JudgeInput> {
  const prompt = buildVideoJudgePrompt({
    packIndex: i.packIndex,
    video: i.video,
    rubricName: i.rubricName,
  });

  const first = await run(cfg.bin, ["-p", prompt, "--model", cfg.model], {
    cwd: i.cwd,
    timeoutMs: cfg.timeoutMs,
  });

  try {
    return parseJudgeJson(first.stdout);
  } catch (err: unknown) {
    const firstMsg = err instanceof Error ? err.message : String(err);
    const retryPrompt = `${prompt}\nYour last answer was not valid JSON because ${firstMsg}. Answer with the JSON object only.`;
    const second = await run(cfg.bin, ["-p", retryPrompt, "--model", cfg.model], {
      cwd: i.cwd,
      timeoutMs: cfg.timeoutMs,
    });
    try {
      return parseJudgeJson(second.stdout);
    } catch (err2: unknown) {
      const secondMsg = err2 instanceof Error ? err2.message : String(err2);
      throw new Error(`the video judge did not return a usable review: ${secondMsg}`);
    }
  }
}
