#!/usr/bin/env node
import "./quiet.js";
import { Command, Option } from "commander";
import { compose, type Studio } from "../app/compose.js";
import type { Format } from "../config/config.js";
import { isKind, KINDS } from "../library/kinds.js";
import type { AddOutcome } from "../library/library.js";
import type { AssetKind, LicenseStatus, SearchHit } from "../library/types.js";
import { ProjectError, type Project } from "../projects/projects.js";

// Who is acting. Agents set STUDIO_ACTOR=agent:<name>; the person leaves it unset.
// (Real enforcement arrives with per-agent tokens on the local API in S2.)
const actor = process.env.STUDIO_ACTOR?.trim() || "person";

const program = new Command()
  .name("studio")
  .description("antro-studio: ideation, editing, taste and the shared asset library")
  .option("--json", "print machine-readable JSON (for agents)");

const json = () => Boolean(program.opts().json);
const list = (v: string, prev: string[] = []) => prev.concat(v.split(",").map((s) => s.trim()).filter(Boolean));

async function withStudio<T>(fn: (s: Studio) => Promise<T>): Promise<T> {
  const s = compose();
  try {
    return await fn(s);
  } finally {
    s.close();
  }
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
    const a = await withStudio(async (s) => {
      const cur = await s.library.get(id);
      if (!cur) throw new Error(`no asset ${id}`);
      return s.library.update(id, {
        tags: uniq([...cur.tags, ...(o.tag ?? [])]),
        mood: uniq([...cur.mood, ...(o.mood ?? [])]),
        license: {
          ...cur.license,
          ...(o.license ? { status: o.license } : {}),
          ...(o.licenseType ? { type: o.licenseType } : {}),
          ...(o.proof ? { proof: o.proof } : {}),
        },
      });
    });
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
  .option("--style <style>")
  .option("--parent <id>", "the long video a short is cut from")
  .action(async (o) => {
    const p = await withStudio((s) =>
      s.projects.create({ title: o.title, brand: o.brand, format: o.format as Format, style: o.style, parent: o.parent, actor }),
    );
    print(p, () => printProject(p));
  });

project
  .command("list")
  .description("all projects, newest first")
  .action(async () => {
    const ps = await withStudio((s) => s.projects.list());
    print(ps, () => {
      if (!ps.length) return console.log("no projects yet");
      for (const p of ps) {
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
    const p = await withStudio((s) => s.projects.get(id));
    print(p, () => printProject(p));
  });

project
  .command("advance")
  .description("finish the current stage (gates may pause it for the person)")
  .argument("<id>")
  .option("--note <text>")
  .action(async (id: string, o) => {
    const p = await withStudio((s) => s.projects.advance(id, actor, o.note));
    print(p, () => printProject(p));
  });

project
  .command("send-back")
  .description("return the project to an earlier stage with notes")
  .argument("<id>")
  .argument("<stage>")
  .requiredOption("--note <text>")
  .action(async (id: string, stage: string, o) => {
    const p = await withStudio((s) => s.projects.sendBack(id, stage, actor, o.note));
    print(p, () => printProject(p));
  });

project
  .command("take-over")
  .description("lock the project from agents (person only)")
  .argument("<id>")
  .action(async (id: string) => {
    personOnly("take-over");
    const p = await withStudio((s) => s.projects.takeOver(id));
    print(p, () => console.log(`${p.id} is yours; agents cannot change it until you hand it back`));
  });

project
  .command("hand-back")
  .description("let agents work on the project again (person only)")
  .argument("<id>")
  .option("--note <text>")
  .action(async (id: string, o) => {
    personOnly("hand-back");
    const p = await withStudio((s) => s.projects.handBack(id, o.note));
    print(p, () => console.log(`${p.id} handed back to agents`));
  });

// ---------------------------------------------------------------- output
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

function printHits(hits: SearchHit[]): void {
  if (!hits.length) return console.log("no matches");
  for (const h of hits) {
    const dur = h.durationMs != null ? fmtDur(h.durationMs) : "";
    const used = h.useCount ? `used ${h.useCount}x` : "unused";
    console.log(`${h.id}  ${h.kind.padEnd(6)} ${dur.padStart(6)}  ${h.licenseStatus.padEnd(11)} ${used.padEnd(9)} ${h.title}  [${[...h.tags, ...h.mood].join(", ")}]`);
  }
}

function printProject(p: Project): void {
  console.log(`${p.id}  "${p.title}"  brand ${p.brand}, ${p.format}${p.lockedBy ? ", taken over by you" : ""}`);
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

function uniq(xs: string[]): string[] {
  return [...new Set(xs)];
}

function personOnly(cmd: string): void {
  if (actor !== "person") throw new ProjectError("person_only", `only the person can ${cmd}`);
}

program.parseAsync().catch((e: Error & { code?: string }) => {
  if (json()) console.error(JSON.stringify({ error: e.code ?? "error", message: e.message }));
  else console.error(`error: ${e.message}`);
  process.exitCode = 1;
});
