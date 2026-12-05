import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { rubricDir, type Rubric } from "./rubric.js";

export interface CriterionPatch {
  id: string;
  weight?: number;
  /** null removes the must-reach score. */
  minScore?: number | null;
  title?: string;
  question?: string;
  anchors?: Partial<Record<1 | 3 | 5, string>>;
}

export interface RubricPatch {
  passScore?: number;
  criteria?: CriterionPatch[];
}

const text = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} can't be empty`);
  return v.trim();
};

/** The key as the file spells it (5 or "5"), so an edit replaces the entry instead of adding a twin. */
function anchorKey(doc: YAML.Document, criterion: number, n: string): string | number {
  const map = doc.getIn(["criteria", criterion, "anchors"], true);
  if (YAML.isMap(map)) {
    for (const pair of map.items) {
      const k = YAML.isScalar(pair.key) ? pair.key.value : pair.key;
      if (String(k) === n) return k as string | number;
    }
  }
  return Number(n);
}

/**
 * The person's rubric edit. Everything is checked first, nothing is half-applied. Comments in the
 * file survive, the version goes up by one, and the old file is kept in rubrics/history/.
 */
export function saveRubric(libraryDir: string, name: string, patch: RubricPatch): { version: number } {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error("bad rubric name");
  const file = join(rubricDir(libraryDir), `${name}.yaml`);
  if (!existsSync(file)) throw new Error(`no rubric ${name}`);
  const original = readFileSync(file, "utf8");
  const doc = YAML.parseDocument(original);
  const rubric = doc.toJSON() as Rubric;
  const sets: [(string | number)[], unknown][] = [];
  const drops: (string | number)[][] = [];

  if (patch.passScore !== undefined) {
    if (typeof patch.passScore !== "number" || !(patch.passScore >= 1 && patch.passScore <= 5)) throw new Error("The pass mark must be a number from 1 to 5");
    if (patch.passScore !== rubric.passScore) sets.push([["passScore"], patch.passScore]);
  }
  for (const c of patch.criteria ?? []) {
    const i = rubric.criteria.findIndex((x) => x.id === c.id);
    if (i < 0) throw new Error(`unknown criterion ${c.id}`);
    const cur = rubric.criteria[i];
    const at = (k: string, ...more: (string | number)[]) => ["criteria", i, k, ...more];
    if (c.weight !== undefined) {
      if (typeof c.weight !== "number" || !(c.weight > 0 && c.weight <= 10)) throw new Error("A weight must be above 0 and at most 10");
      if (c.weight !== cur.weight) sets.push([at("weight"), c.weight]);
    }
    if (c.minScore !== undefined) {
      if (c.minScore === null) {
        if (cur.minScore !== undefined) drops.push(at("minScore"));
      } else {
        if (!Number.isInteger(c.minScore) || c.minScore < 1 || c.minScore > 5) throw new Error("A must-reach score is a whole number from 1 to 5");
        if (c.minScore !== cur.minScore) sets.push([at("minScore"), c.minScore]);
      }
    }
    if (c.title !== undefined && text(c.title, "A title") !== cur.title) sets.push([at("title"), c.title.trim()]);
    if (c.question !== undefined && text(c.question, "A question") !== cur.question) sets.push([at("question"), c.question.trim()]);
    for (const [n, v] of Object.entries(c.anchors ?? {})) {
      if (!["1", "3", "5"].includes(n)) throw new Error(`no anchor ${n}`);
      if (text(v, "A description") !== cur.anchors[Number(n) as 1 | 3 | 5]) sets.push([at("anchors", anchorKey(doc, i, n)), String(v).trim()]);
    }
  }
  if (!sets.length && !drops.length) return { version: rubric.version };

  for (const [p, v] of sets) doc.setIn(p, v);
  for (const p of drops) doc.deleteIn(p);
  doc.setIn(["version"], rubric.version + 1);
  const history = join(rubricDir(libraryDir), "history");
  mkdirSync(history, { recursive: true });
  const old = join(history, `${name}-v${rubric.version}.yaml`);
  if (!existsSync(old)) writeFileSync(old, original);
  writeFileSync(`${file}.tmp`, String(doc));
  renameSync(`${file}.tmp`, file);
  return { version: rubric.version + 1 };
}

const proposalsDir = (libraryDir: string) => join(rubricDir(libraryDir), "proposals");

export function listProposals(libraryDir: string): { file: string; title: string; text: string }[] {
  const dir = proposalsDir(libraryDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".md")).sort().reverse().map((file) => {
    const body = readFileSync(join(dir, file), "utf8");
    return { file, title: body.split("\n")[0].replace(/^#\s*/, "").trim(), text: body };
  });
}

export function dismissProposal(libraryDir: string, file: string): void {
  const p = join(proposalsDir(libraryDir), file);
  if (!/^[A-Za-z0-9_.-]+\.md$/.test(file) || !existsSync(p)) throw new Error("no such proposal");
  unlinkSync(p);
}
