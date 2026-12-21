#!/usr/bin/env node
import { STEP_KEYS, type StepKey, type StepStatus } from "../jobs/job.js";
import "./quiet.js";
import { Command, Option } from "commander";
import YAML from "yaml";
import { smokeTest } from "../downloaders/downloader.js";
import { StudioApi, type ProjectView } from "../api/api.js";
import { compose, type Studio } from "../app/compose.js";
import type { Format } from "../config/config.js";
import { isKind, KINDS } from "../library/kinds.js";
import type { AddOutcome } from "../library/library.js";
import type { AssetKind, LicenseStatus, SearchHit } from "../library/types.js";
import type { Violation } from "../library/taxonomy.js";
import type { Project } from "../projects/projects.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Idea } from "../ideas/ideas.js";
import { loadConfig } from "../config/config.js";
import { VARIANT_KINDS, type EvalSource, type EvalVerdict, type VariantKind } from "../taste/eval.js";

// Who is acting. Agents set STUDIO_ACTOR=agent:<name>; the person leaves it unset.
// The rules for agents live in StudioApi. The MCP server always acts as an agent.
// Inside a Claude Code session (CLAUDECODE is set) the CLI always acts as an agent, so an
// agent's shell command can never use the person's powers (passing gates, licences, take over).
const envActor = process.env.STUDIO_ACTOR?.trim();
const actor = process.env.CLAUDECODE
  ? envActor && envActor !== "person" ? envActor : "agent:claude-code"
  : envActor || "person";

const program = new Command()
  .name("studio")
  .description("antro-studio: ideation, editing, taste and the shared asset library")
  .option("--json", "print machine-readable JSON (for agents)");

const json = () => Boolean(program.opts().json);

// Updates: before each command, show "Update ready" (the CLI's top bar) and start a background
// check when one is due. Never for the update commands themselves or the MCP server's stdout.
program.hook("preAction", async (_root, cmd) => {
  const top = cmd.parent === program ? cmd.name() : cmd.parent?.name();
  if (top === "update" || top === "version" || top === "release-key") return;
  try {
    const { createUpdater, checkInBackground } = await import("../update/index.js");
    const config = loadConfig();
    const u = createUpdater(config);
    u.confirm();
    if (top !== "mcp") {
      const note = u.notice();
      if (note) console.error(note);
    }
    checkInBackground(config, u);
    if (top !== "antro") {
      const { syncInBackground } = await import("../antro/background.js");
      syncInBackground(config);
    }
  } catch {
    /* updates must never break a command */
  }
});
const list = (v: string, prev: string[] = []) => prev.concat(v.split(",").map((s) => s.trim()).filter(Boolean));
/** --where tone=funny --where fit=brand-emg,either  ->  { tone: ["funny"], fit: ["brand-emg", "either"] } */
const where = (v: string, prev: Record<string, string[]> = {}) => {
  const i = v.indexOf("=");
  if (i < 1) throw new Error(`--where needs facet=value, got "${v}"`);
  const k = v.slice(0, i).trim();
  return { ...prev, [k]: [...(prev[k] ?? []), ...list(v.slice(i + 1))] };
};

async function withStudio<T>(fn: (s: Studio) => Promise<T>): Promise<T> {
  const s = compose();
  try {
    await s.ready();
    return await fn(s);
  } finally {
    s.close();
  }
}

function withApi<T>(fn: (api: StudioApi) => Promise<T>): Promise<T> {
  return withStudio((s) => fn(new StudioApi(s, actor)));
}

function print(data: unknown, human: () => void): void {
  if (json()) console.log(JSON.stringify(data, null, 2));
  else human();
}

// ---------------------------------------------------------------- library
const lib = program.command("lib").description("the shared library of music, SFX, footage, styles and more");

lib
  .command("add")
  .description("add files or folders to the library (copied in; files already inside are registered in place)")
  .argument("<paths...>")
  .addOption(new Option("--kind <kind>", "asset kind (default: guessed from the extension)").choices(KINDS.map((k) => k.kind)))
  .option("--title <title>", "title (default: from the file name)")
  .option("--tag <tags>", "tags, comma separated; repeatable", list)
  .option("--mood <moods>", "moods, comma separated; repeatable", list)
  .option("--brand <brands>", "brand hints, comma separated (never a restriction)", list)
  .option("--description <text>")
  .addOption(new Option("--license <status>", "licence status").choices(["ok", "attribution", "restricted", "unknown"]))
  .option("--license-type <type>", "e.g. generated-by-owner, cc0, youtube-audio-library, pixabay")
  .option("--source <source>", "where it came from, e.g. google-flow, freesound")
  .option("--url <url>", "source or licence page")
  .option("--attribution <text>", "credit line when attribution is required")
  .option("--proof <text>", "receipt, download page, or generation record (prompt and date)")
  .option("--move", "move instead of copy")
  .action(async (paths: string[], o) => {
    const res = await withStudio((s) =>
      s.library.add(paths, {
        kind: o.kind as AssetKind | undefined,
        title: o.title,
        tags: o.tag,
        mood: o.mood,
        brands: o.brand,
        description: o.description,
        license: {
          status: o.license as LicenseStatus | undefined,
          type: o.licenseType,
          source: o.source,
          url: o.url,
          attribution: o.attribution,
          proof: o.proof,
        },
        addedBy: actor,
        move: o.move,
      }),
    );
    print(res, () => printAdd(res));
    if (res.some((r) => r.status === "skipped")) process.exitCode = 1;
  });

lib
  .command("search")
  .description("find assets; least recently used first")
  .argument("[text...]", "free text over title, tags, mood and description")
  .option("--kind <kind>")
  .option("--tag <tags>", "all of these tags", list)
  .option("--mood <moods>", "all of these moods", list)
  .option("--min <seconds>", "minimum length", Number)
  .option("--max <seconds>", "maximum length", Number)
  .option("--publishable", "only assets whose licence allows publishing")
  .option("--account <account>", "prefer assets not used recently on this account")
  .option("--where <facet=value>", "facet filter, e.g. tone=funny; repeatable; a,b = either", where, {})
  .option("--limit <n>", "max results", Number, 20)
  .action(async (text: string[], o) => {
    if (o.kind && !isKind(o.kind)) throw new Error(`unknown kind ${o.kind}`);
    const hits = await withStudio(async (s) =>
      s.library.search({
        kind: o.kind,
        text: text.join(" "),
        tags: o.tag,
        mood: o.mood,
        minDurationMs: o.min != null ? o.min * 1000 : undefined,
        maxDurationMs: o.max != null ? o.max * 1000 : undefined,
        publishable: o.publishable,
        account: o.account,
        facets: o.where,
        limit: o.limit,
      }),
    );
    print(hits, () => printHits(hits));
  });

lib
  .command("show")
  .description("all metadata of one asset")
  .argument("<id>")
  .action(async (id: string) => {
    const a = await withStudio((s) => s.library.get(id));
    if (!a) throw new Error(`no asset ${id}`);
    print(a, () => console.log(JSON.stringify(a, null, 2)));
  });

lib
  .command("tag")
  .description("add tags, moods or licence info to an asset")
  .argument("<id>")
  .option("--tag <tags>", "tags to add", list)
  .option("--mood <moods>", "moods to add", list)
  .addOption(new Option("--license <status>").choices(["ok", "attribution", "restricted", "unknown"]))
  .option("--license-type <type>")
  .option("--proof <text>")
  .action(async (id: string, o) => {
    const a = await withApi((api) =>
      api.libTag(id, { tags: o.tag, mood: o.mood, license: { status: o.license, type: o.licenseType, proof: o.proof } }),
    );
    print(a, () => console.log(`updated ${a.id}: tags [${a.tags.join(", ")}], mood [${a.mood.join(", ")}], licence ${a.license.status}`));
  });

lib
  .command("reindex")
  .description("rebuild the search index from the metadata files")
  .action(async () => {
    const n = await withStudio((s) => s.library.reindex());
    print({ assets: n }, () => console.log(`indexed ${n} assets`));
  });

// ---------------------------------------------------------------- projects
const project = program.command("project").description("pieces of content moving through the pipeline");

project
  .command("new")
  .description("start a project")
  .requiredOption("--title <title>")
  .requiredOption("--brand <brand>", "A, B, ...")
  .addOption(new Option("--format <format>").choices(["long", "short", "carousel"]).makeOptionMandatory())
  .option("--language <code>", "en, es, zh (Traditional) or zh-Hans; default: the brand's")
  .option("--style <style>")
  .option("--parent <id>", "the long video a short is cut from")
  .action(async (o) => {
    const v = await withApi((api) =>
      api.projectNew({ title: o.title, brand: o.brand, format: o.format as Format, language: o.language, style: o.style, parent: o.parent }),
    );
    print(v, () => printView(v));
  });

project
  .command("list")
  .description("all projects, newest first")
  .option("--waiting", "only projects waiting for the person")
  .action(async (o) => {
    const vs = await withApi((api) => api.projectList({ waiting: o.waiting }));
    print(vs, () => {
      if (!vs.length) return console.log(o.waiting ? "nothing is waiting for you" : "no projects yet");
      for (const { project: p } of vs) {
        const cur = p.stages.find((x) => x.status === "active" || x.status === "awaiting_person");
        const where = cur ? `${cur.name}${cur.status === "awaiting_person" ? " (waiting for you)" : ""}` : "finished";
        console.log(`${p.id}  ${p.brand}  ${p.format.padEnd(8)} ${where.padEnd(28)} ${p.title}`);
      }
    });
  });

project
  .command("status")
  .argument("<id>")
  .action(async (id: string) => {
    const v = await withApi((api) => api.projectStatus(id));
    print(v, () => printView(v));
  });

project
  .command("poster")
  .description("make (or reuse) a real frame of the project's video and print where it is")
  .argument("<id>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.poster(id));
    print(r, () => console.log(r.file ? `poster.jpg from ${r.source}` : r.error ?? "no video yet"));
  });

project
  .command("edit")
  .description('one simple edit of the cut, as JSON, e.g. \'{"op":"drop","shot":2}\' (ops: trim, drop, move, caption, volume, sfxMove, sfxDelete, musicSwap); undoable')
  .argument("<id>")
  .argument("<json>")
  .action(async (id: string, json: string) => {
    const r = await withApi((api) => api.timelineEdit(id, JSON.parse(json)));
    print({ label: r.label }, () => console.log(`${r.label}. Render a preview to see it.`));
  });

project
  .command("undo")
  .description("take back the newest hand edit of the cut")
  .argument("<id>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.timelineUndo(id));
    print({ label: r.label }, () => console.log(`Undid: ${r.label}`));
  });

project
  .command("cockpit")
  .description("what the video page shows: shots, lanes, caption lines, checks, edit history")
  .argument("<id>")
  .action(async (id: string) => {
    const c = await withApi((api) => api.cockpit(id));
    print(c, () => console.log(`${c.shots.length} shots, ${c.captions.length} caption lines, ${c.sfx.length} sound effects, ${c.edits.length} edits`));
  });

project
  .command("board")
  .description("every video by stage, with who holds it")
  .option("--brand <name>")
  .action(async (o) => {
    const b = await withApi((api) => api.board({ brand: o.brand }));
    print(b, () => {
      for (const c of b.columns) {
        const cards = b.cards.filter((x) => x.stage === c.name);
        if (cards.length) console.log(`${c.title}\n${cards.map((x) => `  ${x.id}  ${x.title} (${x.holder})`).join("\n")}`);
      }
    });
  });

project
  .command("advance")
  .description("finish the current stage (gates may pause it for the person)")
  .argument("<id>")
  .option("--note <text>")
  .action(async (id: string, o) => {
    const v = await withApi((api) => api.advance(id, o.note));
    print(v, () => printView(v));
  });

project
  .command("send-back")
  .description("return the project to an earlier stage with notes")
  .argument("<id>")
  .argument("<stage>")
  .requiredOption("--note <text>")
  .action(async (id: string, stage: string, o) => {
    const v = await withApi((api) => api.sendBack(id, stage, o.note));
    print(v, () => printView(v));
  });

project
  .command("take-over")
  .description("lock the project from agents (person only)")
  .argument("<id>")
  .action(async (id: string) => {
    const v = await withApi((api) => api.takeOver(id));
    print(v, () => console.log(`${id} is yours; agents cannot change it until you hand it back`));
  });

project
  .command("hand-back")
  .description("let agents work on the project again (person only)")
  .argument("<id>")
  .option("--note <text>")
  .action(async (id: string, o) => {
    const v = await withApi((api) => api.handBack(id, o.note));
    print(v, () => console.log(`${id} handed back to agents`));
  });

// ---------------------------------------------------------------- production (stages 5-7)
const media = program.command("media").description("raw recordings of a project");

media
  .command("add")
  .description("copy a voiceover or capture footage into the project")
  .argument("<project>")
  .argument("<files...>")
  .addOption(new Option("--role <role>").choices(["voice", "capture"]).makeOptionMandatory())
  .action(async (id: string, files: string[], o) => {
    const out = await withApi((api) => api.mediaAdd(id, files, o.role));
    print(out, () => out.forEach((f) => console.log(`added ${f}`)));
  });

program
  .command("transcribe")
  .description("words with timings for the project's voiceover (installs whisper.cpp on first use)")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.transcribe(id));
    print(r, () => console.log(`${r.words} words in ${r.file}`));
  });

const narrator = program.command("narrator").description("narrator voices made in VoiceStudio (docs/VOICESTUDIO.md)");

narrator
  .command("list")
  .description("the narrators and which one is the default")
  .action(async () => {
    const r = await withApi((api) => api.narratorList());
    print(r, () => {
      if (!r.narrators.length) return console.log("no narrators yet; make one with `studio narrator clone`");
      for (const n of r.narrators) console.log(`${n.id === r.defaultId ? "*" : " "} ${n.id.padEnd(20)} ${n.name}  (${n.language})`);
    });
  });

narrator
  .command("clone")
  .description("make a narrator from one of your own recorded takes (only your own voice, or one you have permission to use)")
  .argument("<project>")
  .requiredOption("--name <name>", "the narrator's name")
  .requiredOption("--line <n>", "script line the take is of", Number)
  .option("--take <k>", "take number (default: the picked take)", Number)
  .option("--i-have-permission", "confirm this is your own voice, or you have permission to use it")
  .action(async (id: string, o) => {
    if (!o.iHavePermission) throw new Error("add --i-have-permission to confirm this is your own voice, or that you have permission to use it");
    const n = await withApi(async (api) => {
      const st = await api.voiceState(id);
      const l = o.line === 0 ? st.whole : st.lines.find((x) => x.n === o.line);
      const take = o.take ?? l?.picked;
      if (!take) throw new Error(`line ${o.line} has no recorded take yet`);
      return api.narratorClone(id, { name: o.name, line: o.line, take });
    });
    print(n, () => console.log(`narrator ${n.id} made from your voice`));
  });

narrator
  .command("remove")
  .description("remove a narrator (takes already made stay)")
  .argument("<narrator>")
  .action(async (nid: string) => {
    const r = await withApi((api) => api.narratorRemove(nid));
    print(r, () => console.log(`removed ${r.removed.id}${r.note ? `. ${r.note}` : ""}`));
  });

narrator
  .command("default")
  .description("choose the narrator used when none is named")
  .argument("<narrator>", "narrator id, or none to go back to recording yourself")
  .action(async (nid: string) => {
    const r = await withApi((api) => api.narratorDefault(nid === "none" ? undefined : nid));
    print(r, () => console.log(r.defaultId ? `default narrator: ${r.defaultId}` : "no default narrator"));
  });

const voice = program.command("voice").description("the voiceover of a project");

voice
  .command("synthesize")
  .description("speak script lines in a narrator's voice (VoiceStudio must be running); each result becomes the picked take")
  .argument("<project>")
  .option("--narrator <id>", "narrator id (default narrator if omitted)")
  .option("--lines <list>", "only these VO lines, e.g. 1,2", list)
  .action(async (id: string, o) => {
    const lines = o.lines ? (o.lines as string[]).map(Number) : undefined;
    if (lines?.some((n) => !Number.isInteger(n) || n < 1)) throw new Error("--lines takes whole line numbers like 1,2");
    const r = await withApi((api) => api.voiceSynthesize(id, { narrator: o.narrator, lines }));
    print(r, () => {
      for (const d of r.done) console.log(`line ${d.line}: take ${d.take} made with ${r.narrator.name}`);
      for (const f of r.failed) console.log(`line ${f.line}: FAILED: ${f.error}`);
      if (r.failed.length) process.exitCode = 1;
    });
  });

const go = program.command("go").description("the agent-driven job: one button from topic to finished video");
go
  .command("start")
  .description("start a video: makes the project and its job, then prints the brief to hand to your helper")
  .argument("<topic...>")
  .requiredOption("--brand <brand>", "brand, e.g. EMG or BLS")
  .option("--research", "research the niche first")
  .option("--style <name>", "style name or group (default: the helper chooses)")
  .option("--project <id>", "use an existing project")
  .action(async (topic: string[], o) => {
    const r = await withApi((api) => api.goStart({ topic: topic.join(" "), brand: o.brand, research: !!o.research, style: o.style, project: o.project }));
    print(r, () => { console.log(`project ${r.id}\n`); console.log(r.prompt); });
  });
go
  .command("status")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.goGet(id));
    print(r, () => {
      if (!r.job) return console.log("no Go job on this project");
      for (const s of r.job.steps) console.log(`${s.status === "done" ? "x" : s.status === "skipped" ? "-" : " "} ${s.title}`);
      console.log(`waiting on: ${(r as any).waitingOn}`);
    });
  });
go
  .command("step")
  .description("tick a step off: research, script, clips, rough, voice, final or handoff")
  .argument("<project>")
  .argument("<key>")
  .option("--status <status>", "done, skipped or pending", "done")
  .option("--note <text>")
  .action(async (id: string, key: string, o) => {
    if (!STEP_KEYS.includes(key as StepKey)) throw new Error(`unknown step ${key}; one of ${STEP_KEYS.join(", ")}`);
    const r = await withApi((api) => api.goStep(id, key as StepKey, o.status as StepStatus, o.note));
    print(r, () => console.log(`${key} ${o.status}; waiting on: ${r.waitingOn}`));
  });
go
  .command("ready")
  .description("the rough preview is rendered: ask the person to check it (never approves it)")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.goReadyForCheck(id));
    print(r, () => console.log(`preview ready for the person's check; waiting on: ${r.waitingOn}`));
  });
go
  .command("approve")
  .argument("<project>")
  .action(async (id: string) => print(await withApi((api) => api.goDecide(id, "approve")), () => console.log("preview approved")));
go
  .command("veto")
  .argument("<project>")
  .argument("<note...>")
  .action(async (id: string, note: string[]) => print(await withApi((api) => api.goDecide(id, "veto", note.join(" "))), () => console.log("preview sent back")));

program
  .command("assemble")
  .description("build timeline.json: cut silences, captions, capture clips, music, SFX, hook title")
  .argument("<project>")
  .option("--style <name>", "style from library/styles (default: the project's, else devlog-punchy)")
  .option("--music <id>", "music asset id (default: least used publishable track for the style's moods)")
  .option("--no-music", "no music")
  .option("--no-sfx", "no sound effects")
  .option("--title <text>", "hook text shown at the start (default: the hook in script.md)")
  .option("--rough", "rough cut before the voice exists: silent scratch voice timed from the script")
  .action(async (id: string, o) => {
    const t = await withApi((api) =>
      (o.rough ? api.assembleRough.bind(api) : api.assemble.bind(api))(id, { style: o.style, music: o.music, noMusic: o.music === false, noSfx: o.sfx === false, title: o.title }),
    );
    print(t, () =>
      console.log(
        `${t.warnings.map((w) => `WARNING: ${w}\n`).join("")}timeline: ${(t.durationMs / 1000).toFixed(1)} s, ${t.video.length} video clips, ${t.voice.length} voice pieces, ` +
          `${t.captions.length} caption words, music ${t.music[0]?.assetId ?? "none"}, ${t.sfx.length} sfx`,
      ),
    );
  });

program
  .command("render")
  .description("render the timeline (preview: half size and fast; final: full size), then run the hard checks")
  .argument("<project>")
  .option("--final", "full quality")
  .action(async (id: string, o) => {
    const quality = o.final ? "final" : "preview";
    let last = -1;
    const res = await withApi((api) =>
      api.render(id, quality, (f) => {
        const pct = Math.floor(f * 10) * 10;
        if (!json() && pct !== last) {
          last = pct;
          process.stderr.write(`rendering ${pct}%\r`);
        }
      }),
    );
    print(res, () => {
      console.log(`\n${res.file}`);
      printChecks(res.report.results);
    });
    if (!res.report.pass) process.exitCode = 2;
  });

const preview = program.command("preview").description("external preview renders");

preview
  .command("adopt")
  .description("adopt an external MP4 as the project's preview, run output hard checks, and advance Preview if passing")
  .argument("<project>")
  .requiredOption("--file <mp4>", "path to the rendered .mp4 file")
  .option("--script <file>", "optional file with the words actually spoken (shown to the judge instead of script.md)")
  .action(async (id: string, o: { file: string; script?: string }) => {
    const script = o.script ? readFileSync(o.script === "-" ? 0 : o.script, "utf8") : undefined;
    const res = await withApi((api) => api.adoptRender(id, o.file, { script }));
    print(res, () => {
      console.log(res.file);
      printChecks(res.report.results);
    });
    if (!res.report.pass) process.exitCode = 2;
  });

program
  .command("check")
  .description("run the hard checks on the timeline and the latest render")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.check(id));
    print(r, () => printChecks(r.results));
    if (!r.pass) process.exitCode = 2;
  });

// ---------------------------------------------------------------- ideas (stage 1)
const idea = program.command("idea").description("the idea backlog: one card per idea in ideas/");

idea
  .command("add")
  .description("add an idea card")
  .argument("<title>")
  .requiredOption("--brand <brand>")
  .addOption(new Option("--format <format>").choices(["long", "short", "carousel"]).default("short"))
  .option("--language <code>", "en, es, zh (Traditional) or zh-Hans; default: the brand's")
  .option("--hook <text>", "a hook option; repeatable", (v: string, prev: string[] = []) => prev.concat(v))
  .option("--source <source>", 'e.g. "person", "git:MyGame"')
  .option("--notes <text>")
  .action(async (title: string, o) => {
    const i = await withApi((api) => api.ideaAdd({ title, brand: o.brand, format: o.format, language: o.language, hooks: o.hook, source: o.source ?? (actor === "person" ? "person" : undefined), notes: o.notes }));
    print(i, () => console.log(`added ${i.id}`));
  });

idea
  .command("list")
  .addOption(new Option("--status <status>").choices(["new", "promoted", "dropped"]))
  .action(async (o) => {
    const is = await withApi((api) => api.ideaList(o.status));
    print(is, () => (is.length ? is.forEach(printIdea) : console.log("no ideas")));
  });

idea
  .command("show")
  .argument("<id>")
  .action(async (id: string) => {
    const i = await withApi((api) => api.ideaGet(id));
    print(i, () => {
      printIdea(i);
      i.hooks.forEach((h) => console.log(`    hook: ${h}`));
      if (i.notes) console.log(`\n${i.notes}`);
    });
  });

idea
  .command("drop")
  .argument("<id>")
  .option("--note <text>", "why")
  .action(async (id: string, o) => {
    const i = await withApi((api) => api.ideaDrop(id, o.note));
    print(i, () => console.log(`dropped ${i.id}`));
  });

idea
  .command("promote")
  .description("turn an idea into a project (it starts at Brief)")
  .argument("<id>")
  .option("--title <title>")
  .option("--style <style>")
  .action(async (id: string, o) => {
    const v = await withApi((api) => api.ideaPromote(id, o));
    print(v, () => printView(v));
  });

program
  .command("games")
  .description("recent commits in your game projects (read-only), for devlog ideas")
  .option("--since <when>", 'git date, e.g. "14 days ago"', "14 days ago")
  .action(async (o) => {
    const repos = await withApi((api) => api.gameActivity(o.since));
    print(repos, () => {
      if (!repos.length) return console.log("no commits found; check gameDirs in studio.yaml");
      for (const r of repos) {
        console.log(`${r.name}${r.active ? "" : " (less active)"}  ${r.commits.length} commits  ${r.path}`);
        for (const c of r.commits.slice(0, 8)) console.log(`  ${c.date.slice(0, 10)}  ${c.subject}`);
      }
    });
  });

// ---------------------------------------------------------------- stage documents
const doc = program.command("doc").description("stage documents of a project: idea, brief, research, script, recording");

doc
  .command("show")
  .argument("<project>")
  .argument("<doc>")
  .action(async (id: string, name: string) => {
    const d = await withApi((api) => api.docRead(id, name));
    print(d, () => console.log(d.text ?? `(no ${name} yet)`));
  });

doc
  .command("write")
  .description("replace a document with the contents of a file (- for stdin); history keeps every version")
  .argument("<project>")
  .argument("<doc>")
  .argument("<file>")
  .action(async (id: string, name: string, file: string) => {
    const text = readFileSync(file === "-" ? 0 : file, "utf8");
    const d = await withApi((api) => api.docWrite(id, name, text));
    print(d, () => console.log(`wrote ${d.file}`));
  });

const script = program.command("script").description("script.md helpers");

script
  .command("check")
  .description("hard checks on script.md: hook, variants, beats, estimated length")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.scriptCheck(id));
    print(r, () => {
      console.log(`about ${r.estimatedSeconds} s spoken`);
      printChecks(r.results);
    });
    if (!r.pass) process.exitCode = 2;
  });

program
  .command("record-sheet")
  .description("make recording.md (voiceover and shot list) and recording.html (teleprompter) from script.md")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.recordSheet(id));
    print(r, () => console.log(`${r.markdown}\n${r.html}`));
  });

// ---------------------------------------------------------------- taste (stage 8)
const review = program.command("review").description("the judge's reviews (stage 8)");

review
  .command("pack")
  .description("build the review pack (frames, contact sheet, transcript, audio levels, rubric, references)")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.reviewPack(id));
    print(r, () => console.log(`${r.index}\n${r.frames.length} frames, ${r.audio.quiet.length} quiet stretches`));
  });

review
  .command("watch")
  .description("a judge that watches the real preview video (Antigravity), then submits its review; the stills judge stays as the fallback")
  .argument("<project>")
  .action(async (id: string) => {
    const r = await withApi((api) => api.reviewWatch(id));
    print(r, () => console.log(`${r.review.verdict}, ${r.review.weighted}/5: ${r.review.summary}`));
  });

review
  .command("show")
  .description("the judge's latest review")
  .argument("<project>")
  .option("--all", "every round")
  .action(async (id: string, o) => {
    const rs = await withApi((api) => api.reviews(id));
    print(o.all ? rs : rs.at(-1) ?? null, () => {
      if (!rs.length) return console.log("no reviews yet");
      for (const r of o.all ? rs : rs.slice(-1)) {
        console.log(`round ${r.round}: ${r.verdict}${r.judgeVerdict ? ` (judge said ${r.judgeVerdict})` : ""}, ${r.weighted}/5 on ${r.rubric.name} v${r.rubric.version}${r.mustPassFailed.length ? `, must-pass failed: ${r.mustPassFailed.join(", ")}` : ""}`);
        for (const sc of r.scores) console.log(`  ${String(sc.score)}  ${sc.criterion.padEnd(12)} ${sc.evidence.map((e) => `${e.atS != null ? `@${e.atS}s ` : ""}${e.note}`).join(" / ")}`);
        for (const f of r.fixes) console.log(`  fix P${f.priority} [${f.stage}]${f.atS != null ? ` @${f.atS}s` : ""} ${f.fix}`);
        console.log(`  ${r.summary}`);
      }
    });
  });

const ab = program.command("ab").description("A/B choices for the person (hook, music, thumbnail)");

ab
  .command("list")
  .argument("<project>")
  .action(async (id: string) => {
    const cs = await withApi((api) => api.abList(id));
    print(cs, () => {
      if (!cs.length) return console.log("no A/B choices");
      for (const c of cs) {
        console.log(`${c.n}. ${c.topic}: ${c.question}${c.pick ? `  (picked ${c.pick.key})` : ""}`);
        for (const op of c.options) console.log(`   ${op.key}  ${op.label}${op.label !== op.value ? `  [${op.value}]` : ""}`);
      }
    });
  });

ab
  .command("pick")
  .description("pick an option (person only); logged for the judge and the lessons")
  .argument("<project>")
  .argument("<n>", "choice number", Number)
  .argument("<option>", "A, B, C or D")
  .option("--reason <text>", "why, in a few words (helps the judge learn)")
  .action(async (id: string, n: number, key: string, o) => {
    const c = await withApi((api) => api.abPick(id, n, key, o.reason));
    print(c, () => console.log(`picked ${c.pick!.key} for ${c.topic}`));
  });

const taste = program.command("taste").description("rubrics, judge agreement and lessons");

taste
  .command("overview")
  .description("taste as numbers behind the Taste page: agreement trend, average score per criterion, recent picks")
  .option("--brand <name>")
  .action(async (o) => {
    const t = await withApi((api) => api.tasteOverview(o.brand));
    print(t, () => {
      for (const a of t.agreement) console.log(`brand ${a.brand}: agreed ${a.agreed}/${a.total}, last 10 ${a.last10Rate == null ? "-" : Math.round(a.last10Rate * 100) + "%"}`);
      for (const c of t.criteria) console.log(`${c.title}: ${c.average.toFixed(1)} over ${c.reviews} reviews`);
      console.log(`${t.picks.length} recent picks`);
    });
  });

taste
  .command("stats")
  .description("how often the judge agreed with you, per brand")
  .action(async () => {
    const st = await withApi((api) => api.tasteStats());
    print(st, () => {
      if (!st.length) return console.log("no judged projects reviewed by you yet");
      for (const x of st) {
        const pct = (r: number | null) => (r == null ? "-" : `${Math.round(r * 100)}%`);
        console.log(`brand ${x.brand}: agreed ${x.agreed}/${x.total} (${pct(x.rate)}), last 10 ${pct(x.last10Rate)}${x.flag ? "  <- review the rubric" : ""}`);
      }
    });
  });

taste
  .command("rubric")
  .description("show a rubric")
  .argument("<brand>")
  .argument("[format]", "", "short")
  .action(async (brand: string, format: string) => {
    const r = await withApi(async (api) => api.rubricGet(brand, format));
    print(r, () => {
      console.log(`${r.name} v${r.version}, pass at ${r.passScore}`);
      for (const c of r.criteria) console.log(`  ${c.id.padEnd(12)} weight ${String(c.weight).padEnd(4)}${c.minScore ? ` must reach ${c.minScore}` : ""}  ${c.title}`);
    });
  });

// ---------------------------------------------------------------- offline blind eval
const evalCmd = program.command("eval").description("offline blind eval of the taste judge");

evalCmd
  .command("add")
  .description("add a short clip (.mp4 file or supported URL) to the offline eval set")
  .argument("<file-or-url>")
  .requiredOption("--brand <brand>", "configured brand, e.g. EMG or BLS")
  .addOption(new Option("--source <source>", "where the clip came from").choices(["own", "public"]))
  .option("--note <text>", "optional short note or title")
  .action(async (target: string, o: { brand: string; source?: EvalSource; note?: string }) => {
    const isUrl = /^https?:\/\//i.test(target);
    const item = await withApi((api) =>
      api.evalAdd({
        ...(isUrl ? { url: target } : { file: target }),
        brand: o.brand,
        source: o.source ?? (isUrl ? "public" : "own"),
        note: o.note,
      }),
    );
    print(item, () => console.log(`added ${item.id}  ${item.brand}  ${item.source}${item.note ? `  ${item.note}` : ""}`));
  });

evalCmd
  .command("variant")
  .description("make a deliberately flawed variant of an eval clip")
  .argument("<item>", "parent eval item id")
  .addOption(new Option("--kind <kind>", "flaw to introduce").choices([...VARIANT_KINDS]).makeOptionMandatory())
  .action(async (item: string, o: { kind: VariantKind }) => {
    const v = await withApi((api) => api.evalVariant(item, o.kind));
    print(v, () => console.log(`created ${v.id}  ${v.brand}  variant:${v.variant}  (from ${v.parent})`));
  });

evalCmd
  .command("list")
  .description("list eval items with pack/label/judge presence flags (booleans only)")
  .action(async () => {
    const items = await withApi((api) => api.evalList());
    print(items, () => {
      if (!items.length) return console.log("no eval items yet");
      for (const it of items) {
        const flags = [it.hasPack ? "pack" : "-", it.hasLabel ? "label" : "-", it.hasJudge ? "judge" : "-"].join(" ");
        const src = it.variant ? `variant:${it.variant}` : it.source;
        console.log(`${it.id}  ${it.brand}  ${src.padEnd(20)} [${flags}]${it.note ? `  ${it.note}` : ""}`);
      }
    });
  });

evalCmd
  .command("pack")
  .description("build the review pack for one eval item, or all items with --all")
  .argument("[item]", "eval item id")
  .option("--all", "build review packs for every eval item")
  .action(async (item: string | undefined, o: { all?: boolean }) => {
    if (o.all) {
      const res = await withApi((api) => api.evalPackAll());
      print(res, () => {
        if (!res.length) return console.log("no eval items to pack");
        for (const r of res) console.log(`${r.item}  ${r.frames} frames  ${r.index}`);
      });
      return;
    }
    if (!item) throw new Error("give an eval item id, or --all");
    const r = await withApi((api) => api.evalPack(item));
    print(r, () => console.log(`${r.index}\n${r.frames.length} frames, ${r.audio.quiet.length} quiet stretches`));
  });

evalCmd
  .command("label")
  .description("record your blind verdict for an eval item (person only)")
  .argument("<item>", "eval item id")
  .argument("<verdict>", "pass or send-back")
  .option("--reason <text>", "optional short reason")
  .action(async (item: string, verdict: string, o: { reason?: string }) => {
    const v: EvalVerdict = verdict === "pass" ? "pass" : verdict === "send-back" || verdict === "send_back" ? "send_back" : (() => { throw new Error(`verdict must be pass or send-back, got "${verdict}"`); })();
    const rec = await withApi((api) => api.evalLabel(item, v, o.reason));
    print(rec, () => console.log(`labelled ${rec.item}: ${rec.verdict}${rec.reason ? ` (${rec.reason})` : ""}`));
  });

evalCmd
  .command("status")
  .description("counts of eval items, packs, labels and judge results (no verdicts)")
  .action(async () => {
    const st = await withApi((api) => api.evalStatus());
    print(st, () => {
      console.log(`total ${st.total}  packed ${st.packed}  labelled ${st.labelled}  judged ${st.judged}  both ${st.both}`);
      console.log(`labelled, not judged: ${st.labelledNotJudged}  |  judged, not labelled: ${st.judgedNotLabelled}`);
      for (const [b, c] of Object.entries(st.byBrand).sort(([a], [d]) => a.localeCompare(d))) {
        console.log(`  ${b}: total ${c.total}, packed ${c.packed}, labelled ${c.labelled}, judged ${c.judged}`);
      }
    });
  });

program
  .command("mcp")
  .description("serve the studio's operations to agents over MCP (stdio); always acts as an agent")
  .action(async () => {
    const { serveStdio } = await import("../mcp/server.js");
    const s = compose();
    await s.ready();
    await serveStdio(s);
  });


// ---------------------------------------------------------------- references
// ---------------------------------------------------------------- downloader
program
  .command("fetch")
  .description("our own downloader: download a post's video (Instagram for now), or show what it finds with --info")
  .argument("[url]")
  .option("--info", "only show the metadata and formats; download nothing")
  .option("--dir <dir>", "where to save (default: downloader.dir in studio.yaml)")
  .option("--debug", "print each request (status, redirects, size) to stderr, to see where a platform changed")
  .option("--smoke", "the weekly check: extract the known posts in downloader.smokeUrls and report which platforms broke")
  .action(async (url: string | undefined, o) => {
    const withDl = <T>(fn: (s: Studio) => Promise<T>) =>
      withStudio((s) => {
        if (o.debug) s.downloader.http.trace = (l) => console.error(`  [debug] ${l}`);
        return fn(s);
      });
    if (o.smoke) {
      const r = await withDl((s) => smokeTest(s.downloader, s.config.downloader.smokeUrls));
      print(r, () => {
        if (!r.length) console.log("no downloader.smokeUrls in studio.yaml");
        for (const x of r) console.log(`${x.ok ? "ok    " : "BROKEN"} ${x.platform ?? "?"}  ${x.url}${x.ok ? `  (${x.formats} formats)` : `  ${x.error?.code}: ${x.error?.message}`}`);
      });
      if (r.some((x) => !x.ok)) process.exitCode = 1;
      return;
    }
    if (!url) throw new Error("give a link, or --smoke");
    if (o.info) {
      const info = await withDl((s) => s.downloader.info(url));
      print(info, () => {
        console.log(`${info.platform} ${info.id}  ${info.title ?? ""}`);
        if (info.channel) console.log(`  @${info.channel}${info.uploader ? ` (${info.uploader})` : ""}`);
        if (info.description) console.log(`  ${info.description.slice(0, 200).replace(/\n/g, " ")}`);
        const counts = [info.viewCount != null && `${info.viewCount} views`, info.likeCount != null && `${info.likeCount} likes`, info.commentCount != null && `${info.commentCount} comments`].filter(Boolean);
        if (counts.length) console.log(`  ${counts.join(", ")}`);
        const all = info.formats.length ? info.formats : (info.entries ?? []).flatMap((e) => e.formats);
        for (const f of all) console.log(`  ${f.kind.padEnd(11)} ${f.width ?? "?"}x${f.height ?? "?"}${f.bitrate ? ` ${Math.round(f.bitrate / 1000)} kbps` : ""}`);
      });
      return;
    }
    const d = await withDl((s) => s.downloader.download(url, o.dir ?? s.config.downloader.dir));
    print(d, () => console.log(`saved ${d.file}\nnext: studio ref add ${d.file} --url ${url}   (or just: studio ref add ${url})`));
  });

lib
  .command("visual")
  .description("thumbnail and waveform peaks of one asset (made once, cached)")
  .argument("<id>")
  .action(async (id: string) => {
    const v = await withApi((api) => api.libVisual(id));
    print(v, () => console.log(v.thumb ? `thumbnail ${v.thumb}` : v.peaks ? `waveform of ${v.peaks.length} peaks` : "nothing to show"));
  });

const ref = program
  .command("ref")
  .description("reference videos broken down into sortable facets, grouped into styles, with reusable hooks");

ref
  .command("groups")
  .description("style groups with their member references and shared facets")
  .action(async () => {
    const g = await withApi((api) => api.styleGroups());
    print(g, () => { for (const x of g) console.log(`${x.title} (${x.count})${x.avgRating ? `, rated ${x.avgRating.toFixed(1)}` : ""}`); });
  });

ref
  .command("add")
  .description("measure a video (cuts, loudness, beats, transcript), keep stills, and create its reference entry; give a file, or a link to download it with our own downloader")
  .argument("<file-or-url>")
  .option("--url <url>", "where the video was found (for a file)")
  .option("--title <title>")
  .option("--slug <slug>", "name for the id (default: from the file name, or <platform>-<post id>)")
  .option("--keep-source", "keep the video file (default: delete it once measured; only stills are kept)")
  .option("--no-transcribe", "skip speech-to-text (beats and loudness are still measured)")
  .action(async (input: string, o) => {
    const isUrl = /^https?:\/\//i.test(input);
    const a = await withStudio((s) =>
      isUrl
        ? s.references.addUrl(input, s.config.downloader.dir, { title: o.title, slug: o.slug, transcribe: o.transcribe, addedBy: actor })
        : s.references.addFile(input, { url: o.url, title: o.title, slug: o.slug, deleteSource: !o.keepSource, transcribe: o.transcribe, addedBy: actor }),
    );
    const m = (a.data as any).measured;
    print(a, () => {
      console.log(`${a.id}  ${a.title}`);
      const src = (a.data as any).source;
      if (src?.platform) console.log(`  from ${src.platform}${src.channel ? ` @${src.channel}` : ""}${src.viewCount != null ? `, ${src.viewCount} views` : ""}${src.likeCount != null ? `, ${src.likeCount} likes` : ""}`);
      console.log(`  ${m.durationS}s ${m.aspect ?? ""}, ${m.cuts} cuts${m.avgShotS ? ` (avg shot ${m.avgShotS}s)` : ""}${m.loudnessLufs != null ? `, ${m.loudnessLufs} LUFS, LRA ${m.lra}` : ""}`);
      const au = (a.data as any).audio;
      if (au) console.log(`  audio: ${au.bpm ? `~${au.bpm} BPM (beat confidence ${au.beatConfidence})` : "no steady beat"}${au.cutsOnBeat != null ? `, ${Math.round(au.cutsOnBeat * 100)}% of cuts on a beat` : ""}, ${au.silences.length} silences`);
      const tr = (a.data as any).transcript;
      if (tr) console.log(`  transcript (${tr.by}): ${tr.text.slice(0, 120)}${tr.text.length > 120 ? "..." : ""}`);
      for (const w of (a.data as any).warnings ?? []) console.log(`  warning: ${w}`);
      console.log(`  stills: ${((a.data as any).media ?? []).length} kept; facets are empty until an agent or you fill them (studio ref facet)`);
    });
  });

ref
  .command("import")
  .description("import breakdowns from a folder with references/, styles/, hooks/ and media/")
  .argument("<dir>")
  .action(async (dir: string) => {
    const r = await withStudio((s) => s.references.importDir(dir, actor));
    print(r, () => {
      console.log(`${r.added.length} added, ${r.updated.length} updated`);
      printViolations(r.violations);
    });
    if (r.violations.length) process.exitCode = 1;
  });

ref
  .command("list")
  .description("references (or hooks/styles with --kind), filtered by facets, optionally grouped")
  .argument("[text...]")
  .addOption(new Option("--kind <kind>").choices(["reference", "style", "hook"]).default("reference"))
  .option("--where <facet=value>", "facet filter, e.g. hook.type=anticipation; repeatable; a,b = either", where, {})
  .option("--by <facet>", "group by a facet, e.g. style, tone, hook.type, fit")
  .option("--limit <n>", "max results", Number, 500)
  .action(async (text: string[], o) => {
    await withStudio(async (s) => {
      const q = { kind: o.kind as AssetKind, text: text.join(" "), facets: o.where, limit: o.limit };
      if (o.by) {
        const groups = s.library.groupBy(o.by, q);
        const titles = new Map(s.library.search({ ...q, limit: 10_000 }).map((h) => [h.id, h.title]));
        print(groups, () => {
          if (!groups.length) return console.log(`nothing has a "${o.by}" facet`);
          for (const g of groups) {
            console.log(`${g.value}  (${g.count})`);
            for (const id of g.ids) console.log(`    ${id}  ${titles.get(id) ?? ""}`);
          }
        });
      } else {
        const hits = s.library.search(q);
        print(hits, () => {
          if (!hits.length) return console.log("no matches");
          for (const h of hits) {
            const f = Object.entries(h.facets).filter(([k]) => ["style", "hook.type", "tone", "fit"].includes(k)).map(([k, v]) => `${k}=${v.join(",")}`);
            console.log(`${h.id}  ${h.title}  [${f.join("  ")}]`);
          }
        });
      }
    });
  });

ref
  .command("show")
  .description("everything about one reference, hook or style")
  .argument("<id>")
  .action(async (id: string) => {
    const a = await withStudio((s) => s.library.get(id));
    if (!a) throw new Error(`no asset ${id}`);
    print(a, () => console.log(YAMLish(a)));
  });

ref
  .command("facet")
  .description("set facets on a reference, hook or style; values must be in library/taxonomy.yaml")
  .argument("<id>")
  .argument("<facet=value...>", "e.g. tone=funny,chaotic hook.type=anticipation")
  .option("--replace", "replace all facets instead of merging")
  .action(async (id: string, pairs: string[], o) => {
    const facets = pairs.reduce((acc, p) => where(p, acc), {} as Record<string, string[]>);
    const r = await withStudio((s) => s.references.setFacets(id, facets, o.replace));
    print(r, () => {
      if (r.violations.length) printViolations([{ id, violations: r.violations }]);
      else console.log(`${id}: ${Object.entries(r.asset.facets ?? {}).map(([k, v]) => `${k}=${v.join(",")}`).join("  ")}`);
    });
    if (r.violations.length) process.exitCode = 1;
  });

ref
  .command("verdict")
  .description("your rating and why (person only); a reference counts for the judge once both are set")
  .argument("<id>")
  .option("--rating <1-5>", "how much you like it", Number)
  .option("--why <text>", "why it is good (the judge reads this)")
  .option("--copy <text>", "what to copy")
  .option("--avoid <text>", "what to avoid")
  .action(async (id: string, o) => {
    const a = await withApi((api) => api.refVerdict(id, { rating: o.rating, why: o.why, copy: o.copy, avoid: o.avoid }));
    const v = (a.data as any).verdict;
    print(a, () => console.log(`${id}: rating ${v.rating ?? "-"}, ${v.confirmed ? "confirmed, the judge will use it" : "not confirmed yet (needs rating and why)"}`));
  });

ref
  .command("check")
  .description("list facets that are not in the vocabulary (library/taxonomy.yaml)")
  .action(async () => {
    const r = await withStudio((s) => s.references.check());
    print(r, () => (r.length ? printViolations(r) : console.log("all facets are in the vocabulary")));
    if (r.length) process.exitCode = 1;
  });

ref
  .command("vocab")
  .description("show the vocabulary, or one facet's values")
  .argument("[facet]")
  .action(async (facet?: string) => {
    await withStudio(async (s) => {
      const t = s.taxonomy;
      const data = facet ? { [facet]: t.values(facet) } : Object.fromEntries([...t.facets].map(([k, v]) => [k, [...v]]));
      print(data, () => {
        for (const [k, v] of Object.entries(data)) console.log(`${k}: ${v.join(", ")}`);
      });
    });
  });

// ---------------------------------------------------------------- output
function printIdea(i: Idea): void {
  const where = i.status === "promoted" ? ` -> ${i.project}` : i.status === "dropped" ? " (dropped)" : "";
  console.log(`${i.id}  ${i.brand}  ${i.format.padEnd(8)} ${i.title}${where}`);
}

function printAdd(res: AddOutcome[]): void {
  let added = 0;
  for (const r of res) {
    if (r.status === "added") {
      added++;
      const a = r.asset;
      console.log(`added   ${a.id}  ${a.file}  ${fmtProbe(a.probe)}  licence: ${a.license.status}`);
    } else if (r.status === "exists") {
      console.log(`exists  ${r.asset.id}  ${r.asset.file}`);
    } else {
      console.log(`skipped ${r.file}: ${r.reason}`);
    }
  }
  console.log(`${added} added, ${res.filter((r) => r.status === "exists").length} already in the library, ${res.filter((r) => r.status === "skipped").length} skipped`);
}

function printChecks(results: { id: string; pass: boolean; severity: string; message: string }[]): void {
  for (const r of results) {
    const mark = r.pass ? "pass" : r.severity === "block" ? "FAIL" : "warn";
    console.log(`  ${mark.padEnd(4)}  ${r.id.padEnd(18)} ${r.message}`);
  }
}

function printHits(hits: SearchHit[]): void {
  if (!hits.length) return console.log("no matches");
  for (const h of hits) {
    const dur = h.durationMs != null ? fmtDur(h.durationMs) : "";
    const used = h.useCount ? `used ${h.useCount}x` : "unused";
    console.log(`${h.id}  ${h.kind.padEnd(6)} ${dur.padStart(6)}  ${h.licenseStatus.padEnd(11)} ${used.padEnd(9)} ${h.title}  [${[...h.tags, ...h.mood].join(", ")}]`);
  }
}

function printView(v: ProjectView): void {
  printProject(v.project);
  if (v.notes.length) console.log(`  notes for ${v.stage?.name}:\n${v.notes.map((n) => `    - ${n}`).join("\n")}`);
  if (v.files.length) console.log(`  files: ${v.files.join(", ")}`);
}

function printProject(p: Project): void {
  console.log(`${p.id}  "${p.title}"  brand ${p.brand}, ${p.format}, ${p.language ?? "en"}${p.lockedBy ? ", taken over by you" : ""}`);
  for (const st of p.stages) {
    const mark = { done: "✓", active: "▶", awaiting_person: "⏸", pending: "·", skipped: "–" }[st.status];
    const extra = st.status === "awaiting_person" ? "  waiting for you" : st.status === "skipped" ? "  skipped" : "";
    console.log(`  ${mark} ${st.name}${extra}`);
  }
}

function fmtProbe(pr: { durationMs?: number; width?: number; height?: number; loudnessLufs?: number }): string {
  const parts: string[] = [];
  if (pr.durationMs != null) parts.push(fmtDur(pr.durationMs));
  if (pr.width && pr.height) parts.push(`${pr.width}x${pr.height}`);
  if (pr.loudnessLufs != null) parts.push(`${pr.loudnessLufs} LUFS`);
  return parts.join(", ");
}

function fmtDur(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function printViolations(list: { id: string; violations: Violation[] }[]): void {
  for (const { id, violations } of list) {
    for (const v of violations) console.log(`  ${id}: ${v.facet}${v.value ? `=${v.value}` : ""} (${v.problem})`);
  }
  if (list.length) console.log("add accepted values to library/taxonomy.yaml, or fix the entry");
}

/** Compact, readable dump for humans; agents use --json. */
function YAMLish(o: unknown): string {
  return YAML.stringify(o, { lineWidth: 0 });
}


// ---------------------------------------------------------------- antro link (S4)
function printPlan(plan: import("../antro/link.js").HandoffPlan): void {
  console.log(`Hand off ${plan.project} to antro${plan.brand ? ` (brand ${plan.brand.name})` : ""}:`);
  for (const a of plan.accounts) console.log(`  ${a.platform} @${a.account.handle}${a.title ? `  title: ${a.title}` : ""}\n    ${a.caption.replace(/\n/g, "\n    ")}`);
  printChecks(plan.checks.map((c) => ({ ...c, severity: "block" })) as any);
}

program
  .command("handoff <project>")
  .description("stage Handoff: create the draft in antro and submit its posts (antro's release rules decide the rest)")
  .option("--dry-run", "show what would be sent and the checks; send nothing")
  .action(async (id: string, o: { dryRun?: boolean }) => {
    await withApi(async (api) => {
      if (o.dryRun) {
        const plan = await api.handoffPlan(id);
        print(plan, () => printPlan(plan));
        return;
      }
      const r = await api.handoff(id);
      print(r, () => {
        console.log(`Handed off to antro (content ${r.contentId}):`);
        for (const p of r.posts) {
          const what = p.state === "awaiting_approval" ? "waiting for you to approve in antro" : p.state === "veto_window" ? `auto-approves at ${p.autoApproveAt} unless you veto` : p.state;
          console.log(`  ${p.platform} @${p.handle}: ${what}${p.error ? ` (${p.error})` : ""}${p.problems?.length ? `\n    antro problems: ${p.problems.join("; ")}` : ""}`);
        }
      });
    });
  });

const antroCmd = program.command("antro").description("the link to antro (publishing): status, sync, token");

antroCmd
  .command("status")
  .description("is antro reachable, and which antro accounts each brand hands off to")
  .action(async () => {
    await withApi(async (api) => {
      const st: any = await api.antroStatus();
      print(st, () => {
        if (!st.connected) return console.log(`antro at ${st.url}: not connected. ${st.error}`);
        console.log(`antro ${st.version ?? ""} at ${st.url}: connected`);
        for (const b of st.brands) {
          console.log(`  ${b.studioBrand} -> ${b.antroBrand ?? "?"}${b.problem ? `  (${b.problem})` : ""}`);
          for (const a of b.accounts) console.log(`      ${a}`);
        }
      });
    });
  });

antroCmd
  .command("sync [project]")
  .description("read back handed-off posts: published, vetoed (back to Review), your edits, failed")
  .option("--background", "quiet; used by the automatic sync")
  .action(async (id: string | undefined, o: { background?: boolean }) => {
    if (o.background) {
      await withApi((api) => api.antroSync()).catch(() => undefined);
      return;
    }
    await withApi(async (api) => {
      const changes = await api.antroSync(id);
      print(changes, () => {
        if (!changes.length) return console.log("Nothing new from antro.");
        for (const c of changes) console.log(`  ${c.project}  ${c.platform} @${c.handle}: ${c.from} -> ${c.to}${c.note ? `  (${c.note})` : ""}`);
      });
    });
  });

antroCmd
  .command("token [token]")
  .description("the agent token from antro's Agents page (the person only); --clear removes it")
  .option("--clear", "remove the stored token")
  .action(async (token: string | undefined, o: { clear?: boolean }) => {
    if (actor !== "person") throw new Error("only the person can set the antro token");
    const { writeAntroToken, antroTokenFile } = await import("../antro/token.js");
    if (o.clear) writeAntroToken(undefined);
    else if (token) writeAntroToken(token);
    else throw new Error("give the token from antro's Agents page, or --clear");
    print({ ok: true, file: antroTokenFile() }, () => console.log(o.clear ? "antro token removed." : `antro token saved in ${antroTokenFile()}. Check it with: studio antro status`));
  });

// ---------------------------------------------------------------- version and updates
program
  .command("version")
  .description("the running version, and where the studio home is")
  .action(async () => {
    const { buildInfo, StudioHome } = await import("../update/index.js");
    const b = buildInfo();
    const config = loadConfig();
    const home = new StudioHome(config.home);
    const out = { app: b.app, version: b.version, commit: b.commit, home: config.home, installed: home.installed(), current: home.current()?.version };
    print(out, () => console.log(`antro-studio ${b.version}${b.version === "dev" ? " (git clone)" : ""}\nhome: ${config.home}${out.installed ? "" : " (not an installed studio home)"}`));
  });

const personOnly = (what: string) => {
  if (actor !== "person") throw new Error(`only the person can ${what}; agents can read update status`);
};

async function updater() {
  const { createUpdater } = await import("../update/index.js");
  return createUpdater(loadConfig());
}

function printUpdateStatus(st: import("../update/updater.js").UpdateStatus): void {
  print(st, () => {
    console.log(`antro-studio ${st.version}${st.running !== st.version ? ` (this process: ${st.running})` : ""}  ·  updates: ${st.mode}${st.prerelease ? " (with pre-releases)" : ""}`);
    if (st.note) console.log(st.note);
    if (st.ready) console.log(`Update ready: ${st.ready.version}  ·  install: studio update install${st.ready.url ? `\n  notes: ${st.ready.url}` : ""}`);
    else if (st.latest) console.log(`Up to date (newest release: ${st.latest.version})`);
    if (st.lastCheck) console.log(`last check: ${st.lastCheck}${st.lastError ? `  ·  error: ${st.lastError}` : ""}`);
    if (st.rollback) console.log(`roll back to ${st.rollback.to}: studio update rollback`);
    if (st.busy.length) console.log(`busy: ${st.busy.join(", ")} (an install waits for these)`);
    if (st.pending.length) {
      console.log(`\n${st.pending.length} file(s) you changed have a newer shipped version to merge (then delete the copy):`);
      for (const p of st.pending) console.log(`  ${p.path}  <-  ${p.copy}`);
    }
  });
}

const update = program.command("update").description("self-update from GitHub releases (docs/UPDATES.md)");

update
  .command("status")
  .description("version, mode, whether an update is ready, files waiting to be merged")
  .action(async () => printUpdateStatus((await updater()).status()));

update
  .command("check")
  .description("look for a newer release now; download, verify and prepare it")
  .option("--force", "also offer a version that was rolled back")
  .option("--background", "quiet; used by the automatic checks")
  .action(async (o: { force?: boolean; background?: boolean }) => {
    const u = await updater();
    if (o.background) {
      await u.check({ background: true }).catch(() => undefined);
      return;
    }
    printUpdateStatus(await u.check({ force: o.force }));
  });

update
  .command("install")
  .description("install the ready update (the person only); running work finishes on the old version")
  .action(async () => {
    personOnly("install updates");
    const u = await updater();
    const st = await u.install();
    if (!json()) console.log(`Installed antro-studio ${u.currentVersion()}. New commands use it now; restart Claude Code to restart the studio's MCP server.`);
    printUpdateStatus(st);
  });

update
  .command("rollback")
  .description("go back to the version before the last update (the person only)")
  .action(async () => {
    personOnly("roll back updates");
    printUpdateStatus(await (await updater()).rollback());
  });

update
  .command("mode <mode>")
  .description("tell (show Update ready), auto (install when idle) or off (the person only)")
  .option("--prerelease", "include pre-releases")
  .option("--no-prerelease", "stable releases only")
  .action(async (mode: string, o: { prerelease?: boolean }) => {
    personOnly("change the update mode");
    const u = await updater();
    u.setMode(mode as any, o.prerelease);
    printUpdateStatus(u.status());
  });

update
  .command("token [token]")
  .description("optional GitHub token (fine-grained, Contents: read-only) for a private releases repo (the person only)")
  .option("--clear", "remove the stored token")
  .action(async (token: string | undefined, o: { clear?: boolean }) => {
    personOnly("set the update token");
    const { writeToken, tokenFile } = await import("../update/index.js");
    if (o.clear) writeToken(undefined);
    else if (token) writeToken(token);
    else throw new Error("give a token, or --clear");
    print({ ok: true, file: tokenFile() }, () => console.log(o.clear ? "Token removed." : `Token saved in ${tokenFile()} (readable only by your Windows user).`));
  });

update
  .command("migrate")
  .description("run data migrations for this version (the updater runs this during install)")
  .action(async () => {
    const { migrate } = await import("../update/migrations.js");
    const r = await migrate(loadConfig().home);
    print(r, () => console.log(r.ran.length ? `Migrated data ${r.from} -> ${r.to}: ${r.ran.join("; ")}` : "Data is up to date."));
  });

update
  .command("setup")
  .description("first install into a studio home (run by install.ps1)")
  .requiredOption("--home <dir>", "the studio home, e.g. D:\\antro-studio")
  .option("--adopt <clone>", "copy projects, ideas, library, .tools and studio.local.yaml from an existing git clone")
  .action(async (o: { home: string; adopt?: string }) => {
    personOnly("set up the studio");
    const { buildInfo, StudioHome } = await import("../update/index.js");
    const { setupHome } = await import("../update/updater.js");
    const { appRoot } = await import("../update/build.js");
    const { systemClock } = await import("../util/clock.js");
    const b = buildInfo();
    const cfgAsset = loadConfig(o.home).update.asset;
    const r = setupHome({ home: new StudioHome(o.home), version: b.version, publicKey: b.publicKey, appRoot, asset: cfgAsset, adopt: o.adopt, clock: systemClock });
    print(r, () => console.log(`antro-studio ${r.version} is set up in ${o.home}.${r.adopted.length ? ` Copied ${r.adopted.join(", ")} from ${o.adopt}.` : ""}${r.pending ? ` ${r.pending} library file(s) differ from the shipped ones; see studio update status.` : ""}\nRun it with ${path.join(o.home, "studio.cmd")}, and open Claude Code in ${o.home} for the agents.`));
  });

program
  .command("release-key")
  .description("make a release signing key pair: SIGNING_KEY (secret) and RELEASE_PUBKEY (variable) for GitHub Actions")
  .action(async () => {
    const { generateKey } = await import("../update/sign.js");
    const k = generateKey();
    print(k, () => console.log(`Add these in the studio repo: Settings -> Secrets and variables -> Actions.\n\nSecret   SIGNING_KEY     ${k.seed}\nVariable RELEASE_PUBKEY  ${k.publicKey}\n\nKeep SIGNING_KEY private. It is not stored anywhere else.`));
  });

program
  .command("ui")
  .description("open the studio in your browser (also what running `studio` with no command does). It runs in the background.")
  .option("--no-open", "do not open the browser")
  .option("--port <n>", "port (default: port in studio.yaml, 7374)")
  .option("--foreground", "stay in this window instead of running in the background (for developers)")
  .action(async (o: { open: boolean; port?: string; foreground?: boolean }) => {
    personOnly("use the web UI");
    if (!o.foreground) {
      // Run the server in a hidden background process so closing a window cannot stop it.
      const { startUiInBackground } = await import("../ui/background.js");
      const cfg = loadConfig();
      const port = o.port ? Number(o.port) : cfg.port;
      const { buildInfo } = await import("../update/index.js");
      const url = await startUiInBackground({ home: cfg.home, port, entry: process.argv[1], version: buildInfo().version });
      console.log(`antro studio is open at ${url}`);
      if (o.open) (await import("../ui/open.js")).openBrowser(url);
      return;
    }
    const s = compose();
    const api = new StudioApi(s, actor);
    const { startUi } = await import("../ui/server.js");
    const { openBrowser } = await import("../ui/open.js");
    const port = o.port ? Number(o.port) : s.config.port;
    let ui: Awaited<ReturnType<typeof startUi>> | undefined;
    let sync: NodeJS.Timeout | undefined;
    const stop = () => { if (sync) clearInterval(sync); void (ui?.close() ?? Promise.resolve()).then(() => { s.close(); process.exit(0); }); };
    // After an update: free the port, then start the new version in the background.
    const restart = () => {
      if (sync) clearInterval(sync);
      void (ui?.close() ?? Promise.resolve()).then(async () => {
        s.close();
        const { spawnBackgroundUi } = await import("../ui/background.js");
        spawnBackgroundUi({ home: s.config.home, port, entry: process.argv[1] });
        process.exit(0);
      });
    };
    try {
      ui = await startUi(s, api, { port, onQuit: stop, onRestart: restart });
    } catch (e: any) {
      s.close();
      if (e.code === "EADDRINUSE") {
        console.log(`The studio is already open at http://127.0.0.1:${port}`);
        return;
      }
      throw e;
    }
    console.log(`antro studio is running at ${ui.url}`);
    if (o.open) openBrowser(ui.url);
    // Keep antro in step: publish results come back while the studio is open.
    sync = setInterval(() => void s.antro.sync().catch(() => undefined), s.config.antro.syncMinutes * 60_000);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });

program
  .command("stop")
  .description("stop the studio that runs in the background")
  .action(async () => {
    personOnly("stop the studio");
    const { stopBackgroundUi } = await import("../ui/background.js");
    const stopped = stopBackgroundUi(loadConfig().home);
    console.log(stopped ? "The studio is stopped." : "The studio was not running.");
  });

// Double-clicking the launcher runs `studio` with nothing else: that opens the UI.
if (process.argv.length <= 2) process.argv.push("ui");

program.parseAsync().catch((e: Error & { code?: string; report?: { results: any[] } }) => {
  if (e.report && !json()) printChecks(e.report.results);
  if (json()) console.error(JSON.stringify({ error: e.code ?? "error", message: e.message }));
  else console.error(`error: ${e.message}`);
  process.exitCode = 1;
});
