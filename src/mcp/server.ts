import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { StudioApi } from "../api/api.js";
import type { Studio } from "../app/compose.js";
import { DOCS } from "../docs/docs.js";
import { KINDS } from "../library/kinds.js";

const brand = z.string().describe("brand name from studio.yaml, e.g. A (game dev) or B (interesting topics)");
const format = z.enum(["short", "long", "carousel"]);
const projectId = z.string().describe("project id, e.g. p_20261204_1305_a1b2");
const doc = z.enum(Object.keys(DOCS) as [keyof typeof DOCS, ...(keyof typeof DOCS)[]]);

/** The MCP actor is always an agent: the person's powers never go through MCP. */
export function mcpActor(env = process.env.STUDIO_ACTOR): string {
  const a = env?.trim();
  return !a || a === "person" ? "agent:claude" : a.startsWith("agent:") ? a : `agent:${a}`;
}

/**
 * MCP tools: the same operations as the CLI, as a thin layer over StudioApi (spec 6.1).
 * Every result is JSON text; errors come back as tool errors with the reason.
 */
export function createMcpServer(studio: Studio, actor = mcpActor()): McpServer {
  const api = new StudioApi(studio, actor);
  const server = new McpServer({ name: "antro-studio", version: "0.2.0" });

  const tool = <S extends z.ZodRawShape>(name: string, description: string, shape: S, fn: (a: z.infer<z.ZodObject<S>>, extra: any) => Promise<unknown>) =>
    server.registerTool(name, { description, inputSchema: shape }, (async (args: any, extra: any) => {
      try {
        const out = await fn(args, extra);
        return { content: [{ type: "text" as const, text: JSON.stringify(out ?? { ok: true }, null, 2) }] };
      } catch (e: any) {
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: e.code ?? "error", message: e.message, report: e.report }) }] };
      }
    }) as any);

  // ---------------------------------------------------------------- ideas
  tool("idea_add", "Add an idea card to the backlog (stage 1). Give 3 hook options when you can.", {
    title: z.string(), brand, format, hooks: z.array(z.string()).optional(),
    source: z.string().optional().describe('where it came from: "git:<repo>", "person", "research", ...'),
    notes: z.string().optional().describe("why it is worth making, key facts, links"),
  }, (a) => api.ideaAdd(a));
  tool("idea_list", "List idea cards, newest first.", { status: z.enum(["new", "promoted", "dropped"]).optional() }, (a) => api.ideaList(a.status));
  tool("idea_get", "Read one idea card.", { id: z.string() }, (a) => api.ideaGet(a.id));
  tool("idea_drop", "Mark an idea as dropped, with the reason.", { id: z.string(), note: z.string().optional() }, (a) => api.ideaDrop(a.id, a.note));
  tool("idea_promote", "Turn an idea into a project. The card becomes idea.md and the project moves to Brief.", {
    id: z.string(), title: z.string().optional(), style: z.string().optional(),
  }, (a) => api.ideaPromote(a.id, a));

  // ---------------------------------------------------------------- projects
  tool("project_new", "Start a project directly (usually promote an idea instead).", {
    title: z.string(), brand, format, style: z.string().optional(), parent: z.string().optional(),
  }, (a) => api.projectNew(a));
  tool("project_list", "All projects with their current stage. waiting=true lists only those waiting for the person.", {
    waiting: z.boolean().optional(),
  }, async (a) => (await api.projectList(a)).map((v) => ({ id: v.project.id, title: v.project.title, brand: v.project.brand, format: v.project.format, stage: v.stage?.name ?? "finished", waitingForPerson: v.waitingForPerson, lockedByPerson: !!v.project.lockedBy })));
  tool("project_status", "One project: stages, files present, and notes sent back to the current stage (read them before redoing it).", {
    id: projectId,
  }, (a) => api.projectStatus(a.id));
  tool("project_advance", "Finish the current stage. A paused gate or the recording stage stops here and waits for the person.", {
    id: projectId, note: z.string().optional().describe("what you did, shown to the person"),
  }, (a) => api.advance(a.id, a.note));
  tool("project_send_back", "Return a project to an earlier stage with notes saying what to fix.", {
    id: projectId, stage: z.string(), note: z.string(),
  }, (a) => api.sendBack(a.id, a.stage, a.note));

  // ---------------------------------------------------------------- documents
  tool("doc_read", "Read a stage document of a project (idea, brief, research, script, recording).", { id: projectId, doc }, (a) => api.docRead(a.id, a.doc));
  tool("doc_write", "Write a stage document (whole text). Earlier versions and the person's hand edits are kept in history/.", {
    id: projectId, doc, text: z.string(),
  }, (a) => api.docWrite(a.id, a.doc, a.text));
  tool("script_check", "Hard checks on script.md: hook, variants, beats, estimated spoken length vs the format.", { id: projectId }, (a) => api.scriptCheck(a.id));
  tool("recording_sheet", "Make recording.md (voiceover and shot list) and recording.html (teleprompter) from script.md for the person.", {
    id: projectId,
  }, (a) => api.recordSheet(a.id));

  // ---------------------------------------------------------------- production
  tool("media_add", "Copy recordings into the project: role voice (one file) or capture (game footage).", {
    id: projectId, files: z.array(z.string()).min(1).describe("absolute paths"), role: z.enum(["voice", "capture"]),
  }, (a) => api.mediaAdd(a.id, a.files, a.role));
  tool("transcribe", "Word timings for the voiceover (transcript.json). First use downloads whisper.cpp and its model, which takes a while.", {
    id: projectId,
  }, (a) => api.transcribe(a.id));
  tool("assemble", "Build timeline.json: silence cuts, captions, capture clips, music, SFX, hook title. Defaults come from script.md (hook, style).", {
    id: projectId, style: z.string().optional(), music: z.string().optional().describe("music asset id"),
    noMusic: z.boolean().optional(), noSfx: z.boolean().optional(), title: z.string().optional(),
  }, async (a) => {
    const t = await api.assemble(a.id, a);
    return { durationMs: t.durationMs, videoClips: t.video.length, captionWords: t.captions.length, music: t.music[0]?.assetId ?? null, sfx: t.sfx.length, title: t.overlays[0]?.text ?? null };
  });
  tool("timeline_get", "Read timeline.json.", { id: projectId }, (a) => api.timelineGet(a.id));
  tool("timeline_put", "Replace timeline.json with an edited version (same shape as timeline_get).", {
    id: projectId, timeline: z.record(z.string(), z.unknown()),
  }, (a) => api.timelinePut(a.id, a.timeline as any));
  tool("render", "Render the timeline (preview: half size; final: full size) and run the hard checks. A passing preview finishes the Preview stage. Takes minutes.", {
    id: projectId, quality: z.enum(["preview", "final"]).default("preview"),
  }, async (a, extra) => {
    const token = extra?._meta?.progressToken;
    let last = -1;
    const res = await api.render(a.id, a.quality, (f) => {
      const pct = Math.floor(f * 20) * 5;
      if (token === undefined || pct === last) return;
      last = pct;
      void extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: pct, total: 100 } }).catch(() => undefined);
    });
    return res;
  });
  tool("check", "Re-run the hard checks on the timeline and the latest render.", { id: projectId }, (a) => api.check(a.id));

  // ---------------------------------------------------------------- library
  tool("lib_search", "Search the shared library; least recently used first. publishable=true for anything that will be published.", {
    kind: z.enum(KINDS.map((k) => k.kind) as [string, ...string[]]).optional(), text: z.string().optional(),
    tags: z.array(z.string()).optional(), mood: z.array(z.string()).optional(),
    minSeconds: z.number().optional(), maxSeconds: z.number().optional(), publishable: z.boolean().optional(),
    account: z.string().optional(), limit: z.number().int().optional(),
    facets: z.record(z.string(), z.array(z.string())).optional().describe("facet filters from library/taxonomy.yaml, e.g. {\"hook.type\": [\"anticipation\"]}; values of one facet match any"),
  }, async (a) => api.libSearch({
    kind: a.kind as any, text: a.text, tags: a.tags, mood: a.mood, publishable: a.publishable, account: a.account, limit: a.limit ?? 20, facets: a.facets,
    minDurationMs: a.minSeconds != null ? a.minSeconds * 1000 : undefined, maxDurationMs: a.maxSeconds != null ? a.maxSeconds * 1000 : undefined,
  }));
  tool("lib_show", "All metadata of one asset, including licence and where it was used.", { id: z.string() }, (a) => api.libShow(a.id));
  tool("lib_add", "Add files or folders to the library. Licence starts as unknown unless given; only the person can change it later.", {
    paths: z.array(z.string()).min(1), kind: z.enum(KINDS.map((k) => k.kind) as [string, ...string[]]).optional(),
    title: z.string().optional(), tags: z.array(z.string()).optional(), mood: z.array(z.string()).optional(),
    description: z.string().optional(), source: z.string().optional(),
  }, (a) => api.libAdd(a.paths, { kind: a.kind as any, title: a.title, tags: a.tags, mood: a.mood, description: a.description, license: { source: a.source } }));
  tool("lib_tag", "Add tags or moods to an asset.", {
    id: z.string(), tags: z.array(z.string()).optional(), mood: z.array(z.string()).optional(),
  }, (a) => api.libTag(a.id, { tags: a.tags, mood: a.mood }));
  tool("ref_list", "Reference videos the person likes, filtered by facets and optionally grouped by one (e.g. by=style, tone, hook.type). See ref_vocab for the words.", {
    text: z.string().optional(), facets: z.record(z.string(), z.array(z.string())).optional(), by: z.string().optional(),
  }, async (a) => api.refList({ text: a.text, facets: a.facets, by: a.by }));
  tool("ref_vocab", "The fixed vocabulary for facets on references, hooks and styles.", {}, async () => api.refVocab());
  tool("ref_facet", "Set facets on a reference, hook or style. Values must be in the vocabulary; propose new ones to the person instead.", {
    id: z.string(), facets: z.record(z.string(), z.array(z.string())), replace: z.boolean().optional(),
  }, (a) => api.refFacet(a.id, a.facets, a.replace));
  tool("style_list", "Names of the styles in library/styles.", {}, async () => api.styles());

  // ---------------------------------------------------------------- idea sources
  tool("game_activity", "Recent git commits in the person's game projects (read-only), active projects first. For Brand A devlog ideas.", {
    since: z.string().optional().describe('git date, e.g. "14 days ago" or "2026-11-20"'), maxPerRepo: z.number().int().optional(),
  }, (a) => api.gameActivity(a.since, a.maxPerRepo));

  return server;
}

/** `studio mcp`: serve over stdio. Anything printed must go to stderr, since stdout carries the protocol. */
export async function serveStdio(studio: Studio): Promise<void> {
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  const server = createMcpServer(studio);
  await server.connect(new StdioServerTransport());
}
