import { promises as fs } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { StudioApi } from "../api/api.js";
import type { Studio } from "../app/compose.js";
import { DOCS } from "../docs/docs.js";
import { KINDS } from "../library/kinds.js";

const brand = z.string().describe("brand ID from studio.yaml: EMG (EntropyMakethGameth, game dev) or BLS (Baseline Sense, topics)");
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

  // ---------------------------------------------------------------- niche profile
  tool("niche_get", "Read what a channel is about (niche, audience, tone, languages, example channels, topic lanes, notes). Read this before brainstorming ideas or finding scripts. Without a brand, returns every brand. saved=false means the person has not filled it in yet and you are seeing a starting point.", {
    brand: brand.optional(),
  }, (a) => api.nicheGet(a.brand));
  tool("niche_set", "Update the niche profile of a brand. Only the fields you give change. This is the person's description of their own channel: change it only when they ask you to.", {
    brand,
    niche: z.string().optional().describe("one sentence: what the channel is about"),
    audience: z.string().optional(),
    tone: z.string().optional(),
    languages: z.array(z.string()).optional().describe("en, es, zh (Traditional) or zh-Hans"),
    exampleChannels: z.array(z.string()).optional().describe("channel names or links that are close to what this channel wants to be"),
    topics: z.array(z.string()).optional().describe("optional topic lanes"),
    notes: z.string().optional(),
  }, ({ brand: b, ...patch }) => api.nicheSet(b, patch));

  // ---------------------------------------------------------------- ideas
  tool("idea_add", "Add an idea card to the backlog (stage 1). Give an angle, why it should work, and 3 hook options (each tied to a different library hook asset) when you can: the person judges the card at a glance.", {
    title: z.string(), angle: z.string().optional().describe("one line: the take that makes this different from the obvious video"),
    why: z.string().optional().describe("one or two lines: why it should work for this audience"),
    hookAssets: z.array(z.string()).optional().describe("library hook asset id behind each hook option, same order as hooks"), brand, format, language: z.string().optional().describe("en, es, zh (Traditional) or zh-Hans; default: the brand's language"), hooks: z.array(z.string()).optional(),
    source: z.string().optional().describe('where it came from: "git:<repo>", "person", "research", ...'),
    notes: z.string().optional().describe("why it is worth making, key facts, links"),
  }, (a) => api.ideaAdd(a));
  tool("idea_list", "List idea cards, newest first.", { status: z.enum(["new", "kept", "promoted", "dropped"]).optional() }, (a) => api.ideaList(a.status));
  tool("idea_keep", "Mark an idea as wanted (also a taste signal). Normally the person does this; do it only when they ask.", { id: z.string() }, (a) => api.ideaKeep(a.id));
  tool("idea_more_like", "Flag an idea as 'more like this' so the next brainstorm leans toward it. Normally the person does this.", { id: z.string(), note: z.string().optional() }, (a) => api.ideaMoreLike(a.id, a.note));
  tool("idea_feedback", "What the person kept, dropped, asked more of and turned into videos, newest last. Read this before brainstorming and lean toward what they kept.", { brand: z.string().optional(), limit: z.number().optional() }, (a) => api.ideaFeedback(a.brand, a.limit));
  tool("idea_get", "Read one idea card.", { id: z.string() }, (a) => api.ideaGet(a.id));
  tool("idea_drop", "Mark an idea as dropped, with the reason.", { id: z.string(), note: z.string().optional() }, (a) => api.ideaDrop(a.id, a.note));
  tool("idea_promote", "Turn an idea into a project. The card becomes idea.md and the project moves to Brief.", {
    id: z.string(), title: z.string().optional(), style: z.string().optional(),
  }, (a) => api.ideaPromote(a.id, a));

  // ---------------------------------------------------------------- projects
  tool("project_new", "Start a project directly (usually promote an idea instead).", {
    title: z.string(), brand, format, language: z.string().optional().describe("en, es, zh (Traditional) or zh-Hans; default: the brand's language"), style: z.string().optional(), parent: z.string().optional(),
  }, (a) => api.projectNew(a));
  tool("project_list", "All projects with their current stage. waiting=true lists only those waiting for the person.", {
    waiting: z.boolean().optional(),
  }, async (a) => (await api.projectList(a)).map((v) => ({ id: v.project.id, title: v.project.title, brand: v.project.brand, format: v.project.format, language: v.project.language ?? "en", stage: v.stage?.name ?? "finished", waitingForPerson: v.waitingForPerson, lockedByPerson: !!v.project.lockedBy })));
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
  tool("script_options_set", "Save 2-4 (usually 3) script options for the Script stage, side by side for the person to compare and pick. Each option is a full script.md text (front matter with hook, hooks, targetSeconds, style; ## beats with VO:/SHOT:/TEXT: lines). Mark footage the person would have to film with NEW in the SHOT line. Make the options really different (hook, angle, pacing), not three rewordings. Do NOT write script.md yourself and do not pick: the person picks. Replaces earlier options.", {
    id: projectId, style: z.string().optional().describe("library style group id (sty_...) the options were written for"),
    options: z.array(z.object({ title: z.string().describe("3-6 words, shown on the card"), pitch: z.string().optional().describe("one line: why this version"), markdown: z.string() })),
  }, (a) => api.scriptOptionsSet(a.id, a));
  tool("script_options_get", "Read the saved script options with their checks, and which one was picked.", { id: projectId }, (a) => api.scriptOptionsGet(a.id));
  tool("script_feedback", "Which script options the person picked before (and whether they edited them), newest last. Read before writing new options.", { brand: z.string().optional(), limit: z.number().optional() }, (a) => api.scriptFeedback(a.brand, a.limit));
  // ---------------------------------------------------------------- "What's working" research
  const srcNums = z.array(z.number()).describe("numbers of the sources (1 = the first in `sources`) that back this up");
  tool("research_set", "Save a dated 'What's working' report for a brand: trending topics, common hooks, formats, with sources. Do the research first with your own web search (no logging in, no scraping) and the reference library (ref_list). Every topic, hook and format must cite sources by number. Flag a few standout videos; the person decides which become references. Same brand and day replaces. Follow the studio-niche-research skill.", {
    brand, summary: z.string().describe("two or three sentences: what matters most right now"),
    topics: z.array(z.object({ name: z.string(), why: z.string().describe("one line"), heat: z.number().min(1).max(5).optional().describe("1 faint to 5 everywhere"), sources: srcNums })).optional(),
    hooks: z.array(z.object({ pattern: z.string().describe("short name of the hook pattern"), example: z.string().describe("a real or typical line"), hookAsset: z.string().optional().describe("library hook (hok_...) it resembles"), sources: srcNums })).optional(),
    formats: z.array(z.object({ name: z.string(), note: z.string(), seconds: z.number().optional().describe("typical length"), sources: srcNums })).optional(),
    standouts: z.array(z.object({ url: z.string(), title: z.string(), why: z.string() })).optional(),
    sources: z.array(z.object({ title: z.string(), url: z.string(), note: z.string().optional() })),
    fromReferences: z.array(z.string()).optional().describe("ref_ ids from the library you drew on"),
  }, (a) => api.researchSet(a.brand, a));
  tool("research_list", "List 'What's working' reports, newest first. Read the latest before brainstorming ideas or choosing hooks.", { brand: brand.optional() }, (a) => api.researchList(a.brand));
  tool("research_get", "Read one research report by id (rsh_...).", { id: z.string() }, (a) => api.researchGet(a.id));
  tool("script_check", "Hard checks on script.md: hook, variants, beats, estimated spoken length vs the format.", { id: projectId }, (a) => api.scriptCheck(a.id));
  tool("recording_sheet", "Make recording.md (voiceover and shot list) and recording.html (teleprompter) from script.md for the person.", {
    id: projectId,
  }, (a) => api.recordSheet(a.id));

  // ---------------------------------------------------------------- production
  tool("media_add", "Copy recordings into the project: role voice (one file) or capture (game footage).", {
    id: projectId, files: z.array(z.string()).min(1).describe("absolute paths"), role: z.enum(["voice", "capture"]),
  }, (a) => api.mediaAdd(a.id, a.files, a.role));
  tool("narrator_list", "List the narrator voices made in VoiceStudio (id, name, language) and which one is the default. Read this before voice_synthesize.", {}, () => api.narratorList());
  tool("voice_synthesize", "Speak the script's voiceover lines in a narrator's voice (VoiceStudio must be running). Each result becomes the line's newest picked take. Omit lines for all of them; call again for chosen lines with another narrator to switch narrators line by line. Then the person (or voiceBuild in the web page) joins the takes. Failed lines are listed in failed; finished takes are kept.", {
    id: projectId, narrator: z.string().optional().describe("narrator id from narrator_list; default narrator if omitted"), lines: z.array(z.number().int().min(1)).optional().describe("1-based VO line numbers"),
  }, (a) => api.voiceSynthesize(a.id, { narrator: a.narrator, lines: a.lines }));
  tool("transcribe", "Word timings for the voiceover (transcript.json). First use downloads whisper.cpp and its model, which takes a while.", {
    id: projectId,
  }, (a) => api.transcribe(a.id));
  tool("assemble", "Build timeline.json: silence cuts, captions, capture clips, music, SFX, hook title. Defaults come from script.md (hook, style).", {
    id: projectId, style: z.string().optional(), music: z.string().optional().describe("music asset id"),
    noMusic: z.boolean().optional(), noSfx: z.boolean().optional(), title: z.string().optional(),
  }, async (a) => {
    const t = await api.assemble(a.id, a);
    return { durationMs: t.durationMs, videoClips: t.video.length, captionWords: t.captions.length, music: t.music[0]?.assetId ?? null, sfx: t.sfx.length, title: t.overlays[0]?.text ?? null, warnings: t.warnings };
  });
  tool("assemble_rough", "Build the ROUGH timeline before the voiceover exists: a silent scratch voice timed from script.md, with clip cuts, captions, music, SFX and the hook title all done. Needs capture footage added. Do this right after the script so the person previews a nearly finished video; once they record the voice, run `assemble` to replace it.", {
    id: projectId, style: z.string().optional(), music: z.string().optional().describe("music asset id"),
    noMusic: z.boolean().optional(), noSfx: z.boolean().optional(), title: z.string().optional(),
  }, async (a) => {
    const t = await api.assembleRough(a.id, a);
    return { rough: true, durationMs: t.durationMs, videoClips: t.video.length, captionWords: t.captions.length, music: t.music[0]?.assetId ?? null, sfx: t.sfx.length, title: t.overlays[0]?.text ?? null, warnings: t.warnings };
  });
  tool("go_get", "The Go job for a video: its checklist, what it is waiting on (agent, person-check, person-voice, done) and the next step. Read this first when asked to run a video.", { id: projectId }, (a) => api.goGet(a.id));
  tool("go_prompt", "The full brief for running this video's Go job from start to finish.", { id: projectId }, async (a) => ({ prompt: await api.goPrompt(a.id) }));
  tool("go_step", "Tick off a Go step (research, script, clips, rough, voice, final, handoff). Steps after the preview check are refused until the person approves it.", {
    id: projectId, key: z.enum(["research", "script", "clips", "rough", "voice", "final", "handoff"]), status: z.enum(["done", "skipped", "pending"]), note: z.string().optional(),
  }, (a) => api.goStep(a.id, a.key, a.status, a.note));
  tool("go_ready_for_check", "The rough preview (everything but the voice) is built and rendered: ask the person to check it. Starts the veto window for auto-pass brands. Then STOP and read go_get later; never approve it yourself.", { id: projectId }, (a) => api.goReadyForCheck(a.id));
  tool("timeline_get", "Read timeline.json.", { id: projectId }, (a) => api.timelineGet(a.id));
  tool("timeline_put", "Replace timeline.json with an edited version (same shape as timeline_get).", {
    id: projectId, timeline: z.record(z.string(), z.unknown()),
  }, (a) => api.timelinePut(a.id, a.timeline as any));
  tool("storyboard_get", "Read storyboard.json (characters, scenes, shots) or an empty scaffold if none exists yet.", {
    id: projectId,
  }, (a) => api.storyboardGet(a.id));
  tool("storyboard_put", "Write storyboard.json and create isolated shots/<shotId>/ directories. Does not touch overrides.json.", {
    id: projectId, storyboard: z.record(z.string(), z.unknown()),
  }, (a) => api.storyboardPut(a.id, a.storyboard as any));
  tool("overrides_get", "Read non-destructive overrides.json (per-shot trims, drops, caption patches, color, screening notes).", {
    id: projectId,
  }, (a) => api.overridesGet(a.id));
  tool("override_set_shot", "Set non-destructive overrides for one shot without mutating storyboard.json.", {
    id: projectId,
    shotId: z.string(),
    patch: z.record(z.string(), z.unknown()),
  }, (a) => api.overrideSetShot(a.id, a.shotId, a.patch as any));
  tool("screening_note_add", "Pin a spatial/temporal screening feedback note (timestamp + optional [x,y,w,h] bbox) to a shot.", {
    id: projectId,
    shotId: z.string(),
    atMs: z.number().nonnegative(),
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    text: z.string().min(1),
  }, (a) => api.screeningNoteAdd(a.id, a.shotId, { atMs: a.atMs, bbox: a.bbox, text: a.text }));
  tool("storyboard_compile", "Compile storyboard.json + overrides.json into timeline.json while preserving all human overrides.", {
    id: projectId,
    style: z.string().optional(),
    title: z.string().optional(),
  }, async (a) => {
    const t = await api.storyboardCompile(a.id, a);
    return { durationMs: t.durationMs, videoClips: t.video.length, voiceClips: t.voice.length, captionWords: t.captions.length };
  });
  tool("shot_render_entro", "Render one Entro Code2Video shot into projects/<id>/shots/<shotId>/render.mp4 and update storyboard.json.", {
    id: projectId,
    shotId: z.string(),
    backend: z.enum(["auto", "webgpu", "null"]).optional(),
  }, (a) => api.shotRenderEntro(a.id, a.shotId, { backend: a.backend }));
  tool("storyboard_export_edl", "Export timeline.json to a CMX 3600 EDL file for DaVinci Resolve / Premiere Pro.", {
    id: projectId,
  }, (a) => api.storyboardExportEdl(a.id));
  tool("vlm_critique_frame", "Send a rendered keyframe (ideally a 6x6 Visual Anchor Grid PNG) to local Qwen4 VLM for layout/framing critique.", {
    imagePath: z.string(),
    rubricPrompt: z.string().default("Inspect this frame for text overlaps, clipping, readability, and 3D framing. Cite grid cells A1-F6."),
  }, (a) => api.vlmCritiqueFrame(a.imagePath, a.rubricPrompt));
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
  tool(
    "render_adopt",
    "Take an MP4 rendered outside the studio (e.g. a Remotion edit) as the project's preview: copies it to renders/preview.mp4, runs the output hard checks (timeline checks are skipped), and finishes the Preview stage if it passes. Optional scriptFile: the words actually spoken, shown to the judge instead of script.md.",
    {
      id: projectId,
      file: z.string().describe("path to the external .mp4 file"),
      scriptFile: z.string().optional().describe("path to a file with the words actually spoken"),
    },
    async (a) => {
      const script = a.scriptFile ? await fs.readFile(a.scriptFile, "utf8") : undefined;
      return api.adoptRender(a.id, a.file, { script });
    },
  );
  tool("timeline_edit", "One simple, undoable edit of the cut (logged under your name). op: trim {shot,startMs?,durationMs?}, drop {shot}, move {shot,to}, caption {from,to,text?,startMs?,endMs?} (caption word indexes; see cockpit), volume {lane: voice|music|sfx,index,volume 0..1}, sfxMove {index,atMs}, sfxDelete {index}, musicSwap {index,assetId}. Shots play back to back: drop/move/trim close gaps but do not move voice or captions. Render a preview afterwards.", {
    id: projectId,
    op: z.enum(["trim", "drop", "move", "caption", "volume", "sfxMove", "sfxDelete", "musicSwap"]),
    shot: z.number().int().optional(), to: z.number().int().optional(), startMs: z.number().optional(), endMs: z.number().optional(), durationMs: z.number().optional(),
    from: z.number().int().optional(), text: z.string().optional(), lane: z.enum(["voice", "music", "sfx"]).optional(),
    index: z.number().int().optional(), volume: z.number().optional(), atMs: z.number().optional(), assetId: z.string().optional(),
  }, (a) => { const { id, ...op } = a; return api.timelineEdit(id, op as any).then((r) => ({ label: r.label })); });
  tool("timeline_undo", "Take back the newest hand edit of the cut.", { id: projectId }, (a) => api.timelineUndo(a.id).then((r) => ({ label: r.label })));
  tool("cockpit", "What the video page shows: shots (with frame stills), voice peaks, music/SFX lanes, caption lines with word indexes for timeline_edit, checks, loudness, edit history.", { id: projectId }, (a) => api.cockpit(a.id));
  tool("poster", "Make (or reuse) a real frame of the project's video, saved as poster.jpg in the project folder. Returns the file, the source video and the duration. No video yet means no file.", { id: projectId }, (a) => api.poster(a.id));
  tool("board", "Every video by pipeline stage, with who holds it (agent, person, person_editing), poster, score and what the person is asked. Optionally one brand.", { brand: brand.optional() }, (a) => api.board({ brand: a.brand }));
  tool("check", "Re-run the hard checks on the timeline and the latest render.", { id: projectId }, (a) => api.check(a.id));

  // ---------------------------------------------------------------- taste (stage 8)
  tool("rubric_get", "The rubric for a brand and format: criteria, weights, must-pass minimums, anchors for 1, 3 and 5.", {
    brand, format,
  }, async (a) => api.rubricGet(a.brand, a.format));
  tool("review_pack", "Build the review pack for the judge from the latest render: frames, contact sheet, waveform, timed transcript, audio levels, rubric, references, picks, lessons. Returns pack.md and the frame files.", {
    id: projectId,
  }, (a) => api.reviewPack(a.id));
  tool("review_submit", "The judge's review. Only a judge agent with fresh context that did not make the edit should call this. Pass finishes Review; revise sends the project back with the fixes; after the last round it goes to the person.", {
    id: projectId,
    judge: z.string().optional().describe("judge name, default judge"),
    scores: z.array(z.object({
      criterion: z.string(), score: z.number().int().min(1).max(5),
      evidence: z.array(z.object({ atS: z.number().optional(), note: z.string() })).min(1),
    })),
    references: z.array(z.object({ id: z.string(), comparison: z.string() })).optional(),
    fixes: z.array(z.object({
      priority: z.union([z.literal(1), z.literal(2), z.literal(3)]), stage: z.enum(["script", "record", "assemble"]),
      atS: z.number().optional(), fix: z.string(),
    })),
    verdict: z.enum(["pass", "revise", "ask_person"]),
    summary: z.string(),
  }, async (a) => {
    const { id, judge, ...input } = a;
    const res = await api.reviewSubmit(id, input as any, `agent:${judge ?? "judge"}`);
    return { review: { round: res.review.round, verdict: res.review.verdict, judgeVerdict: res.review.judgeVerdict, weighted: res.review.weighted, mustPassFailed: res.review.mustPassFailed }, stage: res.project.stage?.name, waitingForPerson: res.project.waitingForPerson };
  });
  tool("review_get", "All judge reviews of a project, oldest first (the latest is review.json).", { id: projectId }, (a) => api.reviews(a.id));
  tool("eval_list", "List offline blind eval items with booleans only (hasPack, hasLabel, hasJudge). Never returns owner labels.", {}, () => api.evalList());
  tool("eval_pack", "Build the review pack for an offline eval item: frames, contact sheet, waveform, audio levels, rubric, references, picks, lessons. Returns pack.md and the frame files.", {
    item: z.string().describe("eval item id, e.g. e_20261220_clip_a1b2"),
  }, (a) => api.evalPack(a.item));
  tool("eval_submit", "Submit the judge's blind evaluation for an offline eval item. Same input shape as review_submit, plus item. Only a blind judge that has never read labels.jsonl should call this.", {
    item: z.string().describe("eval item id, e.g. e_20261220_clip_a1b2"),
    judge: z.string().optional().describe("judge name, default eval-judge"),
    scores: z.array(z.object({
      criterion: z.string(), score: z.number().int().min(1).max(5),
      evidence: z.array(z.object({ atS: z.number().optional(), note: z.string() })).min(1),
    })),
    references: z.array(z.object({ id: z.string(), comparison: z.string() })).optional(),
    fixes: z.array(z.object({
      priority: z.union([z.literal(1), z.literal(2), z.literal(3)]), stage: z.enum(["script", "record", "assemble"]),
      atS: z.number().optional(), fix: z.string(),
    })),
    verdict: z.enum(["pass", "revise", "ask_person"]),
    summary: z.string(),
  }, async (a) => {
    const { item, judge, ...input } = a;
    const rec = await api.evalJudgeSubmit(item, input as any, `agent:${judge ?? "eval-judge"}`);
    return { item: rec.item, rubric: rec.rubric, rubricVersion: rec.rubricVersion, verdict: rec.verdict, rawVerdict: rec.rawVerdict, weighted: rec.weighted };
  });
  tool("ab_create", "Offer the person an A/B choice (2-4 options) on what matters most: hook, music, thumbnail, title. A picked hook becomes the title text when assembling.", {
    id: projectId, topic: z.string().describe("hook | music | thumbnail | title | ..."), question: z.string(),
    options: z.array(z.object({ label: z.string(), value: z.string() })).min(2).max(4),
  }, (a) => api.abCreate(a.id, a));
  tool("ab_list", "A/B choices of a project and the person's picks.", { id: projectId }, (a) => api.abList(a.id));
  // ---------------------------------------------------------------- antro link (S4)
  tool("antro_status", "Is antro reachable with the studio's token; which antro brand and accounts each studio brand hands off to.", {}, () => api.antroStatus());
  tool("handoff", "Stage Handoff: create (or update) the project's draft in antro from package.md and the final render, one post per brand account that takes the format, and submit them. antro's release rules decide what happens next; nobody here can approve. dry_run=true shows what would be sent and the checks.", {
    id: projectId, dry_run: z.boolean().optional(),
  }, (a) => (a.dry_run ? api.handoffPlan(a.id) : api.handoff(a.id)));
  tool("antro_sync", "Read back handed-off posts from antro: published (permalink), vetoed (the project goes back to Review with the person's note), the person's edits (saved into package.md), failed.", {
    id: projectId.optional(),
  }, (a) => api.antroSync(a.id));

  // ---------------------------------------------------------------- updates (read only for agents)
  tool("update_status", "The studio's version, whether an update is ready for the person to install, and library or skill files with a newer shipped copy beside them to merge. Installing, rolling back and the update mode are the person's.", {}, async () => {
    const { createUpdater } = await import("../update/index.js");
    return createUpdater(studio.config).status();
  });
  tool("taste_stats", "How often the judge agreed with the person, per brand; flag = review the rubric.", {}, () => api.tasteStats());
  tool("taste_signals", "Raw taste signals for a brand: the person's hand edits (before/after files), A/B picks, judge disagreements, and the current lessons.", { brand }, (a) => api.tasteSignals(a.brand));
  tool("lessons_write", "Replace the lessons file for a brand (library/lessons/<brand>.md): short, specific rules learned from the signals.", {
    brand, text: z.string(),
  }, (a) => api.lessonsWrite(a.brand, a.text));
  tool("rubric_propose", "Propose a rubric change for the person to accept or reject. Agents never edit rubrics.", {
    rubric: z.string().describe("e.g. EMG-short"), title: z.string(), body: z.string().describe("what to change, and the evidence from lessons, picks or disagreements"),
  }, (a) => api.rubricPropose(a.rubric, a.title, a.body));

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
  tool("lib_visual", "Thumbnail (path inside the library) and waveform peaks 0..1 of one asset, made once and cached. The studio's pages show the same pictures.", { id: z.string() }, (a) => api.libVisual(a.id));
  tool("ref_groups", "Style groups: each style with its member references, a strip of frames, shared facets and average rating.", {}, () => api.styleGroups());
  tool("taste_overview", "Taste as numbers: per brand judge-person agreement with a trend, average score per rubric criterion, recent scores, recent A/B picks. Optionally one brand.", { brand: brand.optional() }, (a) => api.tasteOverview(a.brand));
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
  tool("ref_add_url", "Download a standout post (Instagram for now) with our own downloader, measure it (cuts, loudness, beats, transcript) and create its reference. The video is deleted after; stills are kept. Only for posts you flagged as standouts: there is a daily cap. Then fill its facets with ref_facet.", {
    url: z.string(), title: z.string().optional(), slug: z.string().optional(),
  }, (a) => api.refAddUrl(a.url, { title: a.title, slug: a.slug }));
  tool("style_list", "Names of the styles in library/styles.", {}, async () => api.styles());

  // ---------------------------------------------------------------- idea sources
  tool("game_activity", "Recent git commits in the person's game projects (read-only), active projects first. For EMG devlog ideas.", {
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
  // The server can run for days inside Claude Code: keep checking every few hours.
  const { checkInBackground, startUpdateTimer } = await import("../update/index.js");
  startUpdateTimer(() => checkInBackground(studio.config));
}
