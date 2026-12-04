import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";

/** library/rubrics/<brand>-<format>.yaml (spec 5.1 layer 2). Versioned; only the person edits it. */
export interface Criterion {
  id: string;
  title: string;
  weight: number;
  /** Must-pass: the video cannot pass with a lower score here. */
  minScore?: number;
  question: string;
  anchors: Record<1 | 3 | 5, string>;
}

export interface Rubric {
  name: string;
  brand: string;
  format: string;
  version: number;
  passScore: number;
  criteria: Criterion[];
}

export function rubricDir(libraryDir: string): string {
  return path.join(libraryDir, "rubrics");
}

export function listRubrics(libraryDir: string): string[] {
  const dir = rubricDir(libraryDir);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".yaml")).map((f) => f.slice(0, -5)).sort() : [];
}

export function loadRubric(libraryDir: string, brand: string, format: string): Rubric {
  const name = `${brand}-${format}`;
  const file = path.join(rubricDir(libraryDir), `${name}.yaml`);
  if (!existsSync(file)) throw new Error(`no rubric ${name}; available: ${listRubrics(libraryDir).join(", ") || "none"}`);
  const r = YAML.parse(readFileSync(file, "utf8")) as Rubric;
  if (!r?.criteria?.length) throw new Error(`rubric ${name} has no criteria`);
  return { ...r, name: r.name ?? name };
}

export type Verdict = "pass" | "revise" | "ask_person";

/** What the judge submits. Times are seconds on the rendered video. */
export interface JudgeInput {
  scores: { criterion: string; score: number; evidence: { atS?: number; note: string }[] }[];
  references?: { id: string; comparison: string }[];
  fixes: { priority: 1 | 2 | 3; stage: "script" | "record" | "assemble"; atS?: number; fix: string }[];
  verdict: Verdict;
  summary: string;
}

export interface Review extends JudgeInput {
  round: number;
  at: string;
  by: string;
  rubric: { name: string; version: number };
  weighted: number;
  mustPassFailed: string[];
  /** The verdict the judge gave, when the studio changed it (e.g. "pass" with a failing score). */
  judgeVerdict?: Verdict;
  hardChecksPass: boolean;
}

/**
 * Check a judge's review against the rubric and settle the verdict:
 * - every criterion scored once, 1-5, each with evidence;
 * - "pass" only if the weighted score reaches passScore, every must-pass criterion holds and the
 *   hard checks pass; otherwise it becomes "revise";
 * - "revise" needs at least one fix; after the last allowed round it becomes "ask_person".
 */
export function settleReview(
  input: JudgeInput,
  rubric: Rubric,
  o: { round: number; maxRounds: number; hardChecksPass: boolean; by: string; at: string },
): Review {
  const errors: string[] = [];
  const byId = new Map(input.scores.map((s) => [s.criterion, s]));
  for (const c of rubric.criteria) {
    const s = byId.get(c.id);
    if (!s) errors.push(`missing score for ${c.id}`);
    else if (!Number.isInteger(s.score) || s.score < 1 || s.score > 5) errors.push(`${c.id}: score must be a whole number 1-5`);
    else if (!s.evidence?.length) errors.push(`${c.id}: give evidence (what you saw, with a time)`);
  }
  for (const s of input.scores) if (!rubric.criteria.some((c) => c.id === s.criterion)) errors.push(`unknown criterion ${s.criterion}`);
  if (errors.length) throw Object.assign(new Error(`review rejected: ${errors.join("; ")}`), { code: "bad_review" });

  const total = rubric.criteria.reduce((a, c) => a + c.weight, 0);
  const weighted = Math.round((rubric.criteria.reduce((a, c) => a + c.weight * byId.get(c.id)!.score, 0) / total) * 100) / 100;
  const mustPassFailed = rubric.criteria.filter((c) => c.minScore && byId.get(c.id)!.score < c.minScore).map((c) => c.id);
  const canPass = weighted >= rubric.passScore && !mustPassFailed.length && o.hardChecksPass;

  let verdict: Verdict = input.verdict;
  if (verdict === "pass" && !canPass) verdict = "revise";
  if (verdict === "revise" && !input.fixes.length) {
    const why = input.verdict === "pass"
      ? ` (the scores don't allow a pass: weighted ${weighted} vs ${rubric.passScore}${mustPassFailed.length ? `, must-pass failed: ${mustPassFailed.join(", ")}` : ""}${o.hardChecksPass ? "" : ", hard checks fail"})`
      : "";
    throw Object.assign(new Error(`review rejected: a revise verdict needs at least one fix${why}`), { code: "bad_review" });
  }
  if (verdict === "revise" && o.round >= o.maxRounds) verdict = "ask_person";

  return {
    ...input,
    verdict,
    ...(verdict !== input.verdict ? { judgeVerdict: input.verdict } : {}),
    round: o.round,
    at: o.at,
    by: o.by,
    rubric: { name: rubric.name, version: rubric.version },
    weighted,
    mustPassFailed,
    hardChecksPass: o.hardChecksPass,
  };
}
