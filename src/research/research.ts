import { ProjectError } from "../projects/projects.js";

/**
 * A dated "What's working" report for one brand (S7d). The agent does the research with its own web
 * search and the reference library; studio only validates, files and shows it. Stored as a library
 * document asset of kind "research" (data = this report), so every agent can read it with lib_show.
 *
 * Every claim points at sources by number (1-based into `sources`), so the person can check at a glance.
 */
export interface ResearchSource { title: string; url: string; note?: string }
export interface ResearchTopic { name: string; why: string; /** 1 (faint) to 5 (everywhere) */ heat: number; sources: number[] }
export interface ResearchHook { pattern: string; example: string; /** library hook asset (hok_*) this resembles, if any */ hookAsset?: string; sources: number[] }
export interface ResearchFormat { name: string; note: string; /** typical length, for the length bar */ seconds?: number; sources: number[] }
export interface ResearchStandout {
  url: string; title: string; why: string;
  /** Set when the person (or agent) saved it as a reference through the breakdown flow. */
  referenceId?: string; savedAt?: string;
}
export interface ResearchReport {
  summary: string;
  topics: ResearchTopic[];
  hooks: ResearchHook[];
  formats: ResearchFormat[];
  standouts: ResearchStandout[];
  sources: ResearchSource[];
  /** Reference library assets the agent looked at (ref_*), as "ref_x" ids. */
  fromReferences: string[];
}

export type ResearchInput = {
  summary: string;
  topics?: { name: string; why: string; heat?: number; sources?: number[] }[];
  hooks?: { pattern: string; example: string; hookAsset?: string; sources?: number[] }[];
  formats?: { name: string; note: string; seconds?: number; sources?: number[] }[];
  standouts?: { url: string; title: string; why: string }[];
  sources: ResearchSource[];
  fromReferences?: string[];
};

const bad = (m: string) => new ProjectError("bad_report", m);
const isUrl = (u: string) => /^https?:\/\/\S+$/i.test(u);

/** Check and normalise what an agent sent. Rules: sources are required and every claim cites one. */
export function normalizeReport(i: ResearchInput): ResearchReport {
  if (!i.summary?.trim()) throw bad("give a short summary: the two or three things that matter most");
  if (!i.sources?.length) throw bad("a report needs sources (title and link). Search the web or read the reference library first");
  const sources = i.sources.map((s, k) => {
    if (!s.title?.trim()) throw bad(`source ${k + 1} needs a title`);
    if (!isUrl(s.url ?? "")) throw bad(`source ${k + 1} needs a full link starting with http`);
    return { title: s.title.trim(), url: s.url.trim(), ...(s.note ? { note: s.note.trim() } : {}) };
  });
  const cite = (what: string, c?: number[]) => {
    if (!c?.length) throw bad(`${what} needs at least one source number (1 to ${sources.length})`);
    for (const n of c) if (!Number.isInteger(n) || n < 1 || n > sources.length) throw bad(`${what} cites source ${n}, but there are only ${sources.length}`);
    return [...new Set(c)].sort((a, b) => a - b);
  };
  const topics = (i.topics ?? []).map((t) => {
    if (!t.name?.trim() || !t.why?.trim()) throw bad("each topic needs a name and a one-line why");
    const heat = Math.round(t.heat ?? 3);
    if (heat < 1 || heat > 5) throw bad(`topic "${t.name}": heat is 1 to 5`);
    return { name: t.name.trim(), why: t.why.trim(), heat, sources: cite(`topic "${t.name}"`, t.sources) };
  });
  const hooks = (i.hooks ?? []).map((h) => {
    if (!h.pattern?.trim() || !h.example?.trim()) throw bad("each hook needs a pattern name and an example line");
    return { pattern: h.pattern.trim(), example: h.example.trim(), ...(h.hookAsset ? { hookAsset: h.hookAsset } : {}), sources: cite(`hook "${h.pattern}"`, h.sources) };
  });
  const formats = (i.formats ?? []).map((f) => {
    if (!f.name?.trim() || !f.note?.trim()) throw bad("each format needs a name and a note");
    if (f.seconds != null && !(f.seconds > 0 && f.seconds <= 3600)) throw bad(`format "${f.name}": seconds must be between 1 and 3600`);
    return { name: f.name.trim(), note: f.note.trim(), ...(f.seconds != null ? { seconds: Math.round(f.seconds) } : {}), sources: cite(`format "${f.name}"`, f.sources) };
  });
  if (topics.length + hooks.length + formats.length === 0) throw bad("give at least one topic, hook or format");
  const standouts = (i.standouts ?? []).map((s) => {
    if (!isUrl(s.url ?? "") || !s.title?.trim() || !s.why?.trim()) throw bad("each standout needs a link, a title and why it stands out");
    return { url: s.url.trim(), title: s.title.trim(), why: s.why.trim() };
  });
  return { summary: i.summary.trim(), topics, hooks, formats, standouts, sources, fromReferences: [...new Set(i.fromReferences ?? [])] };
}
