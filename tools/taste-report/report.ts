import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../../src/config/config.js";
import type { Project, ProjectEvent } from "../../src/projects/projects.js";
import type { EvalItem, EvalJudgeRecord, EvalLabel, EvalSource, EvalVerdict } from "../../src/taste/eval.js";
import type { Review, Verdict } from "../../src/taste/rubric.js";
import { TasteSignals, type AgreementRecord, type IdeaSignal, type PickRecord, type ScriptSignal } from "../../src/taste/signals.js";
import { systemClock } from "../../src/util/clock.js";

/**
 * Taste report: how well the AI judge matches the person, from a studio home's existing taste
 * signals. Everything here only reads. The report holds aggregate numbers: no project ids,
 * titles, notes, reasons, scripts, hooks or pick values.
 */

export const SMALL_TOTAL = 20;
export const SMALL_SIDE = 5;
const DEDUPE_MS = 60_000;
const SENT_BACK_WINDOW_MS = 10 * 60_000;

export type LessonSource = "log" | "git" | "file-time";

export interface LessonUpdate {
  brand: string;
  at: string;
  source: LessonSource;
}

export interface ProjectInfo {
  brand?: string;
  events: ProjectEvent[];
  reviews: Review[];
}

export interface EvalItemInfo {
  id: string;
  brand: string;
  source: EvalSource;
}

export interface EvalLabelInfo {
  item: string;
  verdict: EvalVerdict;
}

export interface EvalJudgeInfo {
  item: string;
  rubric: string;
  rubricVersion: number;
  verdict: Verdict;
}

export interface EvalData {
  items: EvalItemInfo[];
  labels: EvalLabelInfo[];
  judge: EvalJudgeInfo[];
}

export interface TasteData {
  agreement: AgreementRecord[];
  projects: Record<string, ProjectInfo>;
  picks: PickRecord[];
  scripts: ScriptSignal[];
  ideas: IdeaSignal[];
  /** Person versions in document history, counted per brand. */
  handEdits: Record<string, number>;
  lessons: LessonUpdate[];
  eval?: EvalData;
}

export interface LoadOptions {
  /** Ask git for lessons file commit times. Default true. */
  git?: boolean;
}

// ------------------------------------------------------------------ loading

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as T);
  } catch {
    return [];
  }
}

function loadEvalData(libraryDir: string): EvalData {
  const evalDir = path.join(libraryDir, "eval");
  const itemsDir = path.join(evalDir, "items");
  const items: EvalItemInfo[] = [];
  if (existsSync(itemsDir)) {
    for (const d of readdirSync(itemsDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const it = readJson<EvalItem>(path.join(itemsDir, d.name, "item.json"));
      if (it?.id && it.brand && it.source) items.push({ id: it.id, brand: it.brand, source: it.source });
    }
  }
  const labels = readJsonl<EvalLabel>(path.join(evalDir, "labels.jsonl"))
    .filter((l) => l?.item && (l.verdict === "pass" || l.verdict === "send_back"))
    .map((l) => ({ item: l.item, verdict: l.verdict }));
  const judge = readJsonl<EvalJudgeRecord>(path.join(evalDir, "judge.jsonl"))
    .filter((j) => j?.item && typeof j.verdict === "string")
    .map((j) => ({
      item: j.item,
      rubric: j.rubric ?? "unknown",
      rubricVersion: Number(j.rubricVersion ?? 0),
      verdict: j.verdict,
    }));
  return { items, labels, judge };
}

function gitTimes(libraryDir: string, relFile: string): string[] {
  try {
    const out = execFileSync("git", ["log", "--format=%cI", "--", relFile], { cwd: libraryDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => new Date(l).toISOString());
  } catch {
    return [];
  }
}

export function dedupeLessons(xs: LessonUpdate[]): LessonUpdate[] {
  const out: LessonUpdate[] = [];
  const sorted = [...xs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const x of sorted) {
    const prev = [...out].reverse().find((o) => o.brand === x.brand);
    if (prev && Date.parse(x.at) - Date.parse(prev.at) < DEDUPE_MS) {
      if (x.source === "log" && prev.source !== "log") out[out.indexOf(prev)] = x;
      continue;
    }
    out.push(x);
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export async function loadTasteData(home: string, opts: LoadOptions = {}): Promise<TasteData> {
  const cfg = loadConfig(home);
  const ts = new TasteSignals(cfg.libraryDir, (id) => path.join(cfg.projectsDir, id), systemClock);
  const agreement = (await ts.agreementLog()).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const picks = await ts.picks(undefined, Infinity);
  const scripts = await ts.scriptSignals(undefined, Infinity);
  const ideas = await ts.ideaSignals(undefined, Infinity);

  const projectIds = existsSync(cfg.projectsDir)
    ? readdirSync(cfg.projectsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];
  const projects: Record<string, ProjectInfo> = {};
  for (const id of projectIds) {
    const folder = path.join(cfg.projectsDir, id);
    const pj = readJson<Project>(path.join(folder, "project.json"));
    const revDir = path.join(folder, "review");
    const reviews = existsSync(revDir)
      ? readdirSync(revDir).filter((f) => /^\d+\.json$/.test(f)).sort().map((f) => readJson<Review>(path.join(revDir, f))).filter((r): r is Review => !!r)
      : [];
    projects[id] = { brand: pj?.brand, events: Array.isArray(pj?.events) ? pj!.events : [], reviews };
  }

  const handEdits: Record<string, number> = {};
  for (const h of await ts.handEdits(projectIds)) {
    const brand = projects[h.project]?.brand ?? agreement.find((a) => a.project === h.project)?.brand ?? "unknown";
    handEdits[brand] = (handEdits[brand] ?? 0) + 1;
  }

  const brands = [...new Set([...agreement.map((a) => a.brand), ...(await ts.lessonsUpdates()).map((u) => u.brand)])].sort();
  const lessons: LessonUpdate[] = [];
  for (const brand of brands) {
    const found: LessonUpdate[] = [];
    for (const u of await ts.lessonsUpdates(brand)) found.push({ brand, at: new Date(u.at).toISOString(), source: "log" });
    if (opts.git !== false) {
      const rel = path.posix.join("lessons", path.basename(ts.lessonsFile(brand)));
      for (const at of gitTimes(cfg.libraryDir, rel)) found.push({ brand, at, source: "git" });
    }
    if (!found.length) {
      try {
        found.push({ brand, at: statSync(ts.lessonsFile(brand)).mtime.toISOString(), source: "file-time" });
      } catch {
        // no lessons file for this brand
      }
    }
    lessons.push(...found);
  }
  return { agreement, projects, picks, scripts, ideas, handEdits, lessons: dedupeLessons(lessons), eval: loadEvalData(cfg.libraryDir) };
}

// ------------------------------------------------------------------ numbers

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const rate = (agreed: number, n: number): number | null => (n ? r3(agreed / n) : null);

export function wilson(agreed: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.96;
  const p = agreed / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [r3(Math.max(0, centre - half)), r3(Math.min(1, centre + half))];
}

/**
 * Cohen's kappa for two raters and two classes:
 * - bothPass: judge pass, owner pass
 * - tooLenient: judge pass, owner send_back
 * - tooStrict: judge send_back, owner pass
 * - bothSendBack: judge send_back, owner send_back
 * Returns null when undefined (n === 0 or expected chance agreement pe === 1).
 */
export function cohenKappa(bothPass: number, tooLenient: number, tooStrict: number, bothSendBack: number): number | null {
  const n = bothPass + tooLenient + tooStrict + bothSendBack;
  if (!n) return null;
  const po = (bothPass + bothSendBack) / n;
  const pe = ((bothPass + tooLenient) * (bothPass + tooStrict) + (tooStrict + bothSendBack) * (tooLenient + bothSendBack)) / (n * n);
  if (Math.abs(1 - pe) < 1e-12) return null;
  const k = r3((po - pe) / (1 - pe));
  return Object.is(k, -0) ? 0 : k;
}

export interface EvalStat {
  n: number;
  agreed: number;
  rate: number | null;
  wilson: [number, number] | null;
  kappa: number | null;
  bothPass: number;
  bothSendBack: number;
  tooLenient: number;
  tooStrict: number;
  warning?: string;
}

export interface OfflineEvalReport {
  overall: EvalStat;
  brands: Record<string, EvalStat>;
  sources: Record<string, EvalStat>;
  byRubricVersion: Record<string, EvalStat>;
  labelledNotJudged: number;
  judgedNotLabelled: number;
}

export interface Stat {
  n: number;
  agreed: number;
  rate: number | null;
  wilson: [number, number] | null;
  last10Rate: number | null;
}

function stat(xs: AgreementRecord[]): Stat {
  const agreed = xs.filter((x) => x.agreed).length;
  const last = xs.slice(-10);
  return { n: xs.length, agreed, rate: rate(agreed, xs.length), wilson: wilson(agreed, xs.length), last10Rate: rate(last.filter((x) => x.agreed).length, last.length) };
}

const share = (k: number, total: number) => (total ? r3(k / total) : null);

// ------------------------------------------------------------------ report

export interface BuildOptions {
  /** Window size for the rolling series (decisions). Default 10. */
  window?: number;
}

export type DisagreementKind = "too_lenient" | "too_strict" | "escalated_then_approved" | "other";

export interface KindSummary {
  count: number;
  share: number | null;
  byBrand: Record<string, number>;
  /** too_lenient: where the person sent it; too_strict: rubric gate vs judge's own call. */
  split: Record<string, number>;
  topCriteria: { criterion: string; count: number }[];
}

export interface Report {
  coverage: { total: number; first: string | null; last: string | null; warning?: string; brands: Record<string, { n: number; first: string; last: string; warning?: string }> };
  agreement: { overall: Stat; brands: Record<string, Stat> };
  offlineEval: OfflineEvalReport;
  overTime: {
    window: number;
    overallMonthly: { month: string; n: number; agreed: number; rate: number | null }[];
    brands: Record<string, {
      monthly: { month: string; n: number; agreed: number; rate: number | null }[];
      rolling: { from: number; to: number; n: number; rate: number | null; partial: boolean }[];
    }>;
  };
  lessons: Record<string, {
    at: string;
    source: LessonSource;
    before: { n: number; rate: number | null };
    after: { n: number; rate: number | null };
    diffPoints: number | null;
    note?: string;
  }[]>;
  disagreements: {
    total: number;
    kinds: Record<DisagreementKind, KindSummary>;
    byRound: { round: number; n: number; disagreed: number; rate: number | null }[];
  };
  signals: Record<string, {
    abPicks: number;
    abPicksWithReason: number;
    abReasonShare: number | null;
    scriptSignals: number;
    scriptsEdited: number;
    scriptEditedShare: number | null;
    handEdits: number;
    ideaVerdicts: Record<string, number>;
  }>;
}

const month = (at: string) => new Date(at).toISOString().slice(0, 7);
const day = (at: string) => new Date(at).toISOString().slice(0, 10);

function monthly(xs: AgreementRecord[]) {
  const m = new Map<string, AgreementRecord[]>();
  for (const x of xs) m.set(month(x.at), [...(m.get(month(x.at)) ?? []), x]);
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => {
    const agreed = v.filter((x) => x.agreed).length;
    return { month: k, n: v.length, agreed, rate: rate(agreed, v.length) };
  });
}

function rolling(xs: AgreementRecord[], w: number) {
  const out: { from: number; to: number; n: number; rate: number | null; partial: boolean }[] = [];
  for (let i = 0; i < xs.length; i += w) {
    const slice = xs.slice(i, i + w);
    out.push({ from: i + 1, to: i + slice.length, n: slice.length, rate: rate(slice.filter((x) => x.agreed).length, slice.length), partial: slice.length < w });
  }
  return out;
}

function classify(a: AgreementRecord, info: ProjectInfo | undefined) {
  const review = info?.reviews.filter((r) => r.round === a.round).at(-1);
  const scoresOf = (pred: (s: number) => boolean) => (review?.scores ?? []).filter((s) => pred(s.score)).map((s) => s.criterion);
  if (a.judge === "pass" && a.person === "sent_back") {
    const t = Date.parse(a.at);
    const ev = (info?.events ?? [])
      .filter((e) => (e.verb === "sent_back" || e.verb === "vetoed") && Date.parse(e.at) >= t && Date.parse(e.at) - t <= SENT_BACK_WINDOW_MS)
      .sort((x, y) => Date.parse(x.at) - Date.parse(y.at))[0];
    const veto = ev && (ev.verb === "vetoed" || ev.note?.startsWith("Vetoed in antro"));
    const where = veto ? "vetoed_in_antro" : ev?.stage ?? (ev ? "unknown" : (info?.events ?? []).some((e) => e.verb === "vetoed" || e.note?.startsWith("Vetoed in antro")) ? "vetoed_in_antro" : "unknown");
    return { kind: "too_lenient" as const, split: where, criteria: scoresOf((s) => s >= 4) };
  }
  if (a.judge === "revise" && a.person === "approved") {
    return { kind: "too_strict" as const, split: review?.judgeVerdict === "pass" ? "rubric_gate" : "judge_call", criteria: [...scoresOf((s) => s <= 2), ...(review?.mustPassFailed ?? [])] };
  }
  if (a.judge === "ask_person" && a.person === "approved") {
    return { kind: "escalated_then_approved" as const, split: "all", criteria: [...scoresOf((s) => s <= 2), ...(review?.mustPassFailed ?? [])] };
  }
  return { kind: "other" as const, split: "all", criteria: [] as string[] };
}

export function buildReport(data: TasteData, opts: BuildOptions = {}): Report {
  const window = Math.max(1, Math.floor(opts.window ?? 10));
  const all = [...data.agreement].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const brands = [...new Set([...all.map((a) => a.brand), ...data.picks.map((p) => p.brand), ...data.scripts.map((s) => s.brand), ...data.ideas.map((i) => i.brand), ...Object.keys(data.handEdits), ...data.lessons.map((l) => l.brand)])].sort();
  const by = (b: string) => all.filter((a) => a.brand === b);
  const warn = (n: number, who?: string) => (n < SMALL_TOTAL ? (who ? `Only ${n} judged reviews so far for ${who}: too few for firm conclusions.` : `Only ${n} judged reviews so far: too few for firm conclusions. Numbers below are what exists.`) : undefined);

  const coverage: Report["coverage"] = { total: all.length, first: all.length ? day(all[0].at) : null, last: all.length ? day(all.at(-1)!.at) : null, brands: {} };
  const w = warn(all.length);
  if (w) coverage.warning = w;
  for (const b of brands) {
    const xs = by(b);
    if (!xs.length) continue;
    const bw = warn(xs.length, b);
    coverage.brands[b] = { n: xs.length, first: day(xs[0].at), last: day(xs.at(-1)!.at), ...(bw ? { warning: bw } : {}) };
  }

  const agreement = { overall: stat(all), brands: Object.fromEntries(brands.filter((b) => by(b).length).map((b) => [b, stat(by(b))])) };
  const offlineEval = buildOfflineEval(data.eval);

  const overTime: Report["overTime"] = {
    window,
    overallMonthly: monthly(all),
    brands: Object.fromEntries(brands.filter((b) => by(b).length).map((b) => [b, { monthly: monthly(by(b)), rolling: rolling(by(b), window) }])),
  };

  const lessons: Report["lessons"] = {};
  for (const b of brands) {
    const ups = data.lessons.filter((l) => l.brand === b).sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
    if (!ups.length) continue;
    const xs = by(b);
    lessons[b] = ups.map((u, k) => {
      const t = Date.parse(u.at);
      const lo = k ? Date.parse(ups[k - 1].at) : -Infinity;
      const hi = k + 1 < ups.length ? Date.parse(ups[k + 1].at) : Infinity;
      const before = xs.filter((x) => Date.parse(x.at) >= lo && Date.parse(x.at) < t);
      const after = xs.filter((x) => Date.parse(x.at) >= t && Date.parse(x.at) < hi);
      const bs = stat(before);
      const as = stat(after);
      const small = before.length < SMALL_SIDE || after.length < SMALL_SIDE;
      const diff = !small && bs.rate != null && as.rate != null ? Math.round((as.agreed / as.n - bs.agreed / bs.n) * 1000) / 10 : null;
      return {
        at: u.at,
        source: u.source,
        before: { n: bs.n, rate: bs.rate },
        after: { n: as.n, rate: as.rate },
        diffPoints: diff,
        ...(small ? { note: "n too small" } : {}),
      };
    });
  }

  const kinds: Record<DisagreementKind, { count: number; byBrand: Record<string, number>; split: Record<string, number>; crit: Map<string, number> }> = {
    too_lenient: { count: 0, byBrand: {}, split: {}, crit: new Map() },
    too_strict: { count: 0, byBrand: {}, split: {}, crit: new Map() },
    escalated_then_approved: { count: 0, byBrand: {}, split: {}, crit: new Map() },
    other: { count: 0, byBrand: {}, split: {}, crit: new Map() },
  };
  const dis = all.filter((a) => !a.agreed);
  for (const a of dis) {
    const c = classify(a, data.projects[a.project]);
    const k = kinds[c.kind];
    k.count++;
    k.byBrand[a.brand] = (k.byBrand[a.brand] ?? 0) + 1;
    if (c.kind !== "other") k.split[c.split] = (k.split[c.split] ?? 0) + 1;
    for (const id of new Set(c.criteria)) k.crit.set(id, (k.crit.get(id) ?? 0) + 1);
  }
  const kindSummary = Object.fromEntries(
    (Object.keys(kinds) as DisagreementKind[]).map((key) => {
      const k = kinds[key];
      const topCriteria = [...k.crit.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 5).map(([criterion, count]) => ({ criterion, count }));
      return [key, { count: k.count, share: share(k.count, dis.length), byBrand: k.byBrand, split: k.split, topCriteria } satisfies KindSummary];
    }),
  ) as Record<DisagreementKind, KindSummary>;
  const rounds = [...new Set(all.map((a) => a.round))].sort((a, b) => a - b);
  const byRound = rounds.map((round) => {
    const xs = all.filter((a) => a.round === round);
    const disagreed = xs.filter((x) => !x.agreed).length;
    return { round, n: xs.length, disagreed, rate: rate(disagreed, xs.length) };
  });

  const signals: Report["signals"] = {};
  for (const b of brands) {
    const picks = data.picks.filter((p) => p.brand === b);
    const withReason = picks.filter((p) => p.reason && p.reason.trim()).length;
    const scripts = data.scripts.filter((s) => s.brand === b);
    const edited = scripts.filter((s) => s.edited).length;
    const verdicts: Record<string, number> = {};
    for (const i of data.ideas.filter((x) => x.brand === b)) verdicts[i.verdict] = (verdicts[i.verdict] ?? 0) + 1;
    signals[b] = {
      abPicks: picks.length,
      abPicksWithReason: withReason,
      abReasonShare: share(withReason, picks.length),
      scriptSignals: scripts.length,
      scriptsEdited: edited,
      scriptEditedShare: share(edited, scripts.length),
      handEdits: data.handEdits[b] ?? 0,
      ideaVerdicts: verdicts,
    };
  }

  return { coverage, agreement, offlineEval, overTime, lessons, disagreements: { total: dis.length, kinds: kindSummary, byRound }, signals };
}

interface MatchedEval {
  brand: string;
  source: string;
  rubricVersion: string;
  owner: EvalVerdict;
  judge: EvalVerdict;
}

function evalStat(xs: MatchedEval[], who?: string): EvalStat {
  let bothPass = 0;
  let bothSendBack = 0;
  let tooLenient = 0;
  let tooStrict = 0;
  for (const x of xs) {
    if (x.judge === "pass" && x.owner === "pass") bothPass++;
    else if (x.judge === "send_back" && x.owner === "send_back") bothSendBack++;
    else if (x.judge === "pass" && x.owner === "send_back") tooLenient++;
    else tooStrict++;
  }
  const n = xs.length;
  const agreed = bothPass + bothSendBack;
  const warning = n < SMALL_TOTAL
    ? (who
      ? `Only ${n} blind eval clips so far for ${who}: too few for firm conclusions.`
      : `Only ${n} blind eval clips so far: too few for firm conclusions. Numbers below are what exists.`)
    : undefined;
  return {
    n,
    agreed,
    rate: rate(agreed, n),
    wilson: wilson(agreed, n),
    kappa: cohenKappa(bothPass, tooLenient, tooStrict, bothSendBack),
    bothPass,
    bothSendBack,
    tooLenient,
    tooStrict,
    ...(warning ? { warning } : {}),
  };
}

function buildOfflineEval(data: EvalData | undefined): OfflineEvalReport {
  const itemsById = new Map((data?.items ?? []).map((it) => [it.id, it]));
  const latestLabels = new Map<string, EvalLabelInfo>();
  for (const l of data?.labels ?? []) latestLabels.set(l.item, l);
  const latestJudges = new Map<string, EvalJudgeInfo>();
  for (const j of data?.judge ?? []) latestJudges.set(j.item, j);

  let labelledNotJudged = 0;
  let judgedNotLabelled = 0;
  const matched: MatchedEval[] = [];

  for (const [id, label] of latestLabels) {
    const j = latestJudges.get(id);
    if (!j) {
      labelledNotJudged++;
      continue;
    }
    const item = itemsById.get(id);
    matched.push({
      brand: item?.brand ?? "unknown",
      source: item?.source ?? "unknown",
      rubricVersion: `${j.rubric} v${j.rubricVersion}`,
      owner: label.verdict,
      judge: j.verdict === "pass" ? "pass" : "send_back",
    });
  }
  for (const id of latestJudges.keys()) {
    if (!latestLabels.has(id)) judgedNotLabelled++;
  }

  const brandNames = [...new Set(matched.map((m) => m.brand))].sort();
  const sourceOrder = ["own", "public", "variant"];
  const sourceNames = [
    ...sourceOrder.filter((s) => matched.some((m) => m.source === s)),
    ...[...new Set(matched.map((m) => m.source))].filter((s) => !sourceOrder.includes(s)).sort(),
  ];
  const rubricNames = [...new Set(matched.map((m) => m.rubricVersion))].sort();

  return {
    overall: evalStat(matched),
    brands: Object.fromEntries(brandNames.map((b) => [b, evalStat(matched.filter((m) => m.brand === b), b)])),
    sources: Object.fromEntries(sourceNames.map((s) => [s, evalStat(matched.filter((m) => m.source === s), s)])),
    byRubricVersion: Object.fromEntries(rubricNames.map((rv) => [rv, evalStat(matched.filter((m) => m.rubricVersion === rv), rv)])),
    labelledNotJudged,
    judgedNotLabelled,
  };
}

// ------------------------------------------------------------------ markdown

const pct = (x: number | null) => (x == null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const ci = (w: [number, number] | null) => (w ? `${pct(w[0])} to ${pct(w[1])}` : "n/a");
const fmtKappa = (k: number | null) => (k == null ? "n/a" : k.toFixed(3));

function table(head: string[], rows: (string | number)[][]): string {
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
}

export function renderMarkdown(r: Report): string {
  const out: string[] = ["# Taste report: judge versus person", ""];
  if (r.coverage.warning) out.push(`> ${r.coverage.warning}`, "");

  out.push("## Coverage", "");
  out.push(`Judged decisions: ${r.coverage.total}${r.coverage.first ? ` (${r.coverage.first} to ${r.coverage.last})` : ""}.`, "");
  out.push(table(["Brand", "Decisions", "First", "Last", "Note"], Object.entries(r.coverage.brands).map(([b, c]) => [b, c.n, c.first, c.last, c.warning ?? ""])), "");

  out.push("## Agreement", "");
  const row = (name: string, s: Stat) => [name, s.n, s.agreed, pct(s.rate), ci(s.wilson), pct(s.last10Rate)];
  out.push(table(["Brand", "n", "Agreed", "Rate", "95% interval (Wilson)", "Last 10"], [...Object.entries(r.agreement.brands).map(([b, s]) => row(b, s)), row("All", r.agreement.overall)]), "");

  out.push("## Offline eval (blind)", "");
  const ev = r.offlineEval;
  if (!ev.overall.n) {
    out.push("No blind eval clips with both a label and a judge result yet.", "");
  } else {
    if (ev.overall.warning) out.push(`> ${ev.overall.warning}`, "");
    const evRow = (name: string, s: EvalStat) => [
      name, s.n, s.agreed, pct(s.rate), ci(s.wilson), fmtKappa(s.kappa),
      s.bothPass, s.bothSendBack, s.tooLenient, s.tooStrict,
    ];
    const head = ["Group", "n", "Agreed", "Rate", "95% interval (Wilson)", "Cohen's kappa", "Both pass", "Both send back", "Too lenient", "Too strict"];
    out.push(table(head, [
      evRow("All", ev.overall),
      ...Object.entries(ev.brands).map(([b, s]) => evRow(b, s)),
      ...Object.entries(ev.sources).map(([src, s]) => evRow(`source: ${src}`, s)),
    ]), "");
    if (Object.keys(ev.byRubricVersion).length) {
      out.push("By rubric version:", "", table(
        ["Rubric version", ...head.slice(1)],
        Object.entries(ev.byRubricVersion).map(([rv, s]) => evRow(rv, s)),
      ), "");
    }
  }
  out.push(`Labelled, not judged: ${ev.labelledNotJudged}. Judged, not labelled: ${ev.judgedNotLabelled}.`, "");

  out.push("## Over time", "", "Per calendar month (UTC):", "");
  for (const [b, t] of Object.entries(r.overTime.brands)) {
    out.push(`${b}:`, "", table(["Month", "n", "Rate"], t.monthly.map((m) => [m.month, m.n, pct(m.rate)])), "");
  }
  out.push(`Rolling windows of ${r.overTime.window} decisions (oldest first):`, "");
  for (const [b, t] of Object.entries(r.overTime.brands)) {
    out.push(`${b}:`, "", table(["Decisions", "n", "Rate"], t.rolling.map((m) => [`${m.from}-${m.to}${m.partial ? " (partial)" : ""}`, m.n, pct(m.rate)])), "");
  }

  out.push("## Lessons updates", "", "Agreement between the previous update (or the start) and each update, against between it and the next (or the end).", "");
  if (!Object.keys(r.lessons).length) out.push("No lessons updates found.", "");
  for (const [b, ups] of Object.entries(r.lessons)) {
    out.push(`${b}:`, "", table(["Update", "Source", "Before n", "Before rate", "After n", "After rate", "Change"], ups.map((u) => [
      u.at.slice(0, 16).replace("T", " "),
      u.source === "file-time" ? "file-time (last update only)" : u.source,
      u.before.n, pct(u.before.rate), u.after.n, pct(u.after.rate),
      u.diffPoints == null ? "n too small" : `${u.diffPoints > 0 ? "+" : ""}${u.diffPoints.toFixed(1)} points`,
    ])), "");
  }

  out.push("## Kinds of disagreement", "", `Disagreements: ${r.disagreements.total}.`, "");
  const names: Record<string, string> = { too_lenient: "Too lenient (judge passed, person sent back)", too_strict: "Too strict (judge revised, person approved)", escalated_then_approved: "Escalated then approved (judge asked the person, person approved)", other: "Other" };
  const kindRows = Object.entries(r.disagreements.kinds).filter(([k, v]) => k !== "other" || v.count).map(([k, v]) => [names[k], v.count, pct(v.share), Object.entries(v.byBrand).map(([b, n]) => `${b} ${n}`).join(", ") || "-"]);
  out.push(table(["Kind", "Count", "Share", "By brand"], kindRows), "");
  for (const [k, v] of Object.entries(r.disagreements.kinds)) {
    if (!v.count || k === "other") continue;
    out.push(`${names[k]}:`, "");
    if (k === "too_lenient") out.push(`- Where the person sent it: ${Object.entries(v.split).map(([s, n]) => `${s} ${n}`).join(", ")}`);
    if (k === "too_strict") out.push(`- Rubric gate (judge wanted to pass, rubric blocked it): ${v.split.rubric_gate ?? 0}; judge's own call: ${v.split.judge_call ?? 0}`);
    out.push(`- Top criteria: ${v.topCriteria.map((c) => `${c.criterion} ${c.count}`).join(", ") || "none recorded"}`, "");
  }
  out.push("Disagreement rate by review round:", "", table(["Round", "n", "Disagreed", "Rate"], r.disagreements.byRound.map((x) => [x.round, x.n, x.disagreed, pct(x.rate)])), "");

  out.push("## Other taste signals", "");
  out.push(table(["Brand", "A/B picks", "With reason", "Script signals", "Edited", "Hand edits", "Idea verdicts"], Object.entries(r.signals).map(([b, s]) => [
    b, s.abPicks, pct(s.abReasonShare), s.scriptSignals, pct(s.scriptEditedShare), s.handEdits,
    Object.entries(s.ideaVerdicts).map(([v, n]) => `${v} ${n}`).join(", ") || "-",
  ])), "");
  return out.join("\n");
}
