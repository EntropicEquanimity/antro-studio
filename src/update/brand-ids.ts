import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import YAML, { isMap, isScalar } from "yaml";
import { loadConfig } from "../config/config.js";

/** Data migration 2: the brand ids A and B became EMG and BLS. */
export const BRAND_RENAMES: Record<string, string> = { A: "EMG", B: "BLS" };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Rewrites a text file only when the new text differs. */
function edit(file: string, fn: (text: string) => string, done: (what: string) => void, label = ""): boolean {
  if (!existsSync(file)) return false;
  const before = readFileSync(file, "utf8");
  const after = fn(before);
  if (after === before) return false;
  writeFileSync(file, after);
  done(label || file);
  return true;
}

/** Applies fn to each line (without its CR), keeping line endings byte-identical. */
function lineMap(text: string, fn: (line: string, i: number) => string): string {
  return text
    .split("\n")
    .map((raw, i) => {
      const cr = raw.endsWith("\r") ? "\r" : "";
      return fn(cr ? raw.slice(0, -1) : raw, i) + cr;
    })
    .join("\n");
}

const ls = (dir: string): string[] => (existsSync(dir) && statSync(dir).isDirectory() ? readdirSync(dir) : []);
const subdirs = (dir: string) => ls(dir).filter((n) => statSync(path.join(dir, n)).isDirectory());

function walk(dir: string, skip: (full: string) => boolean): string[] {
  const out: string[] = [];
  for (const n of ls(dir)) {
    const full = path.join(dir, n);
    if (skip(full)) continue;
    if (statSync(full).isDirectory()) out.push(...walk(full, skip));
    else out.push(full);
  }
  return out;
}

/** Renames every old brand id to its new one across the studio's data. Returns what changed; a second run returns []. */
export async function renameBrandIds(home: string, map: Record<string, string> = BRAND_RENAMES): Promise<string[]> {
  const changes: string[] = [];
  const rel = (f: string) => path.relative(home, f).split(path.sep).join("/");
  const note = (f: string) => changes.push(rel(f));
  const alt = Object.keys(map).map(esc).join("|");
  const newOf = (old: string) => map[old] ?? old;
  const isOld = (v: unknown): v is string => typeof v === "string" && Object.prototype.hasOwnProperty.call(map, v);
  const rubricRe = new RegExp(`^(${alt})-(\\w+)$`);
  const renameRubric = (s: string) => s.replace(rubricRe, (_m, o, f) => `${newOf(o)}-${f}`);

  const cfg = loadConfig(home);
  const libraryDir = cfg.libraryDir;
  const backups = path.join(home, "backups");
  const app = path.join(home, "app");
  const skipRoot = (full: string) => full === backups || full === app;
  let libraryChanged = false;
  const libNote = (f: string) => {
    libraryChanged = true;
    note(f);
  };

  // Brand ids inside a JSON tree: `brand` keys, rubric names like A-short.
  const fixJson = (node: unknown, parentKey = ""): boolean => {
    let changed = false;
    if (Array.isArray(node)) {
      for (const v of node) changed = fixJson(v, parentKey) || changed;
    } else if (node && typeof node === "object") {
      const o = node as Record<string, unknown>;
      for (const [k, v] of Object.entries(o)) {
        if (k === "brand" && isOld(v)) {
          o[k] = newOf(v);
          changed = true;
        } else if ((k === "rubric" || k === "rubricName" || (k === "name" && parentKey === "rubric")) && typeof v === "string" && rubricRe.test(v)) {
          o[k] = renameRubric(v);
          changed = true;
        } else changed = fixJson(v, k) || changed;
      }
    }
    return changed;
  };
  const editJson = (file: string, topLevelBrandOnly: boolean, done = note, fix?: (data: any) => boolean) => {
    if (!existsSync(file)) return;
    let data: any;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return;
    }
    let changed = false;
    if (fix) changed = fix(data);
    else if (topLevelBrandOnly) {
      if (data && isOld(data.brand)) {
        data.brand = newOf(data.brand);
        changed = true;
      }
    } else changed = fixJson(data);
    if (changed) {
      writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
      done(file);
    }
  };

  // ---- 1. studio.yaml / studio.local.yaml ----
  // The person writes these by hand: rename the key lines in place, so comments, spacing and line endings stay.
  // Only an unusual layout (an old and a new key in one file, or a flow-style brands map) goes through the YAML library.
  type CfgFile = { file: string; lines: string[]; doc?: YAML.Document; dirty: boolean };
  const cfgFiles: CfgFile[] = ["studio.yaml", "studio.local.yaml"]
    .map((n) => path.join(home, n))
    .filter(existsSync)
    .map((file) => {
      const text = readFileSync(file, "utf8");
      return { file, lines: text.split("\n"), dirty: false }; // each line keeps its own \r, if any
    });
  const textOf = (c: CfgFile) => (c.doc ? c.doc.toString() : c.lines.join("\n"));
  const brandsIn = (c: CfgFile): Record<string, any> => {
    const b = (YAML.parse(textOf(c)) ?? {}).brands;
    return b && typeof b === "object" ? b : {};
  };
  const blank = (l: string) => /^\s*(#.*)?\r?$/.test(l);
  /** Entries of the block-style top-level `brands:` map: the key, its line, and the last content line of its body. */
  const brandEntries = (raw: string[]) => {
    const lines = raw.map((l) => l.replace(/\r$/, ""));
    const start = lines.findIndex((l) => /^brands:\s*(#.*)?$/.test(l));
    if (start < 0) return [];
    const out: { key: string; line: number; last: number; indent: string; rest: string }[] = [];
    let indent: string | undefined;
    for (let i = start + 1; i < lines.length && (blank(lines[i]) || /^\s/.test(lines[i])); i++) {
      if (blank(lines[i])) continue;
      indent ??= lines[i].match(/^\s*/)![0];
      const m = lines[i].startsWith(indent) && lines[i].slice(indent.length).match(/^(["']?)([^\s"':#]+)\1\s*:(.*)$/);
      if (m && !/^\s/.test(lines[i].slice(indent.length))) out.push({ key: m[2], line: i, last: i, indent, rest: m[3] });
      else if (out.length) out[out.length - 1].last = i;
    }
    return out;
  };
  const renamed = new Set<string>();
  for (const c of cfgFiles) {
    const brands = brandsIn(c);
    const olds = Object.keys(map).filter((o) => o in brands);
    if (!olds.length) continue;
    const entries = brandEntries(c.lines);
    const plain = olds.every((o) => !(newOf(o) in brands) && entries.some((e) => e.key === o));
    if (plain) {
      for (const e of entries.filter((e) => olds.includes(e.key))) {
        const nw = newOf(e.key);
        const grow = nw.length - e.key.length;
        c.lines[e.line] = (e.indent + c.lines[e.line].slice(e.indent.length).replace(e.key, nw)).replace(
          new RegExp(`^(${esc(e.indent)}["']?${esc(nw)}["']?:)( +)#`),
          (_m, k, sp) => `${k}${" ".repeat(Math.max(1, sp.length - grow))}#`, // keep the comment's column
        );
      }
    } else {
      const doc = YAML.parseDocument(textOf(c));
      const b = doc.get("brands", true);
      if (isMap(b)) {
        const find = (id: string) => b.items.find((p) => (isScalar(p.key) ? p.key.value : p.key) === id);
        for (const old of olds) {
          const pair = find(old)!;
          const target = find(newOf(old));
          if (!target) pair.key = doc.createNode(newOf(old));
          else {
            if (isMap(pair.value)) {
              if (!isMap(target.value)) target.value = pair.value;
              else for (const p of pair.value.items) if (!target.value.has(isScalar(p.key) ? p.key.value : p.key)) target.value.items.push(p);
            }
            b.items.splice(b.items.indexOf(pair), 1);
          }
        }
      }
      c.doc = doc;
    }
    olds.forEach((o) => renamed.add(o));
    c.dirty = true;
  }
  // A brand without antro used to hand off to the antro brand matched by its old id ("B" found antro's "Brand B"); keep that.
  for (const old of renamed) {
    const nw = newOf(old);
    if (cfgFiles.some((c) => brandsIn(c)[nw]?.antro)) continue;
    const holder = [...cfgFiles].reverse().find((c) => nw in brandsIn(c)); // studio.local.yaml first
    if (!holder) continue;
    holder.dirty = true;
    if (holder.doc) {
      const v = holder.doc.getIn(["brands", nw]);
      if (isMap(v)) v.set("antro", old);
      else holder.doc.setIn(["brands", nw], holder.doc.createNode({ antro: old }));
      continue;
    }
    const e = brandEntries(holder.lines).find((x) => x.key === nw)!;
    const value = e.rest.replace(/#.*$/, "").trim();
    if (value.startsWith("{")) {
      holder.lines[e.line] = holder.lines[e.line].replace(/:(\s*)\{\s*(\})?/, (_m, sp, close) => (close ? `:${sp}{ antro: ${old} }` : `:${sp}{ antro: ${old}, `));
    } else if (!value) {
      const child = holder.lines.slice(e.line + 1, e.last + 1).find((l) => !blank(l));
      const indent = child ? child.match(/^\s*/)![0] : `${e.indent}  `;
      holder.lines.splice(e.last + 1, 0, `${indent}antro: ${old}${holder.lines[e.last].endsWith("\r") ? "\r" : ""}`);
    }
  }
  for (const c of cfgFiles) {
    if (!c.dirty) continue;
    writeFileSync(c.file, textOf(c));
    note(c.file);
  }

  // ---- 2. niche ----
  const niche = cfg.nicheDir;
  for (const [old, nw] of Object.entries(map)) {
    const from = path.join(niche, `${old}.yaml`);
    const to = path.join(niche, `${nw}.yaml`);
    if (existsSync(from) && !existsSync(to)) {
      renameSync(from, to);
      changes.push(`${rel(from)} -> ${rel(to)}`);
    }
  }
  const nicheRe = new RegExp(`brands/(${alt})/`, "g");
  for (const n of ls(niche).filter((n) => /\.ya?ml$/.test(n))) {
    edit(path.join(niche, n), (t) => t.replace(nicheRe, (_m, o) => `brands/${newOf(o)}/`), note);
  }

  // ---- 3 and 4. projects and ideas ----
  const bodyRe = new RegExp(`^Brand (${alt}), `);
  const brandLineRe = new RegExp(`^brand:\\s*(["']?)(${alt})\\1\\s*$`);
  /** Idea card: front matter `brand:` line and the generated "Brand B, long." body line. */
  const fixIdea = (frontMatter: boolean) => (t: string) => {
    let state: "start" | "fm" | "body" = "start";
    return lineMap(t, (line, i) => {
      if (state === "start") state = line === "---" && i === 0 ? "fm" : "body";
      else if (state === "fm" && line === "---") return (state = "body"), line;
      if (state === "fm") {
        const m = frontMatter && line.match(brandLineRe);
        return m ? `brand: ${m[1]}${newOf(m[2])}${m[1]}` : line;
      }
      return line.replace(bodyRe, (_m, o) => `${newOf(o)}, `);
    });
  };
  for (const n of ls(cfg.ideasDir).filter((n) => n.endsWith(".md"))) edit(path.join(cfg.ideasDir, n), fixIdea(true), note);
  for (const p of subdirs(cfg.projectsDir)) {
    const dir = path.join(cfg.projectsDir, p);
    editJson(path.join(dir, "project.json"), true);
    editJson(path.join(dir, "job.json"), true);
    editJson(path.join(dir, "review", "pack", "pack.json"), false);
    for (const n of ls(path.join(dir, "review")).filter((n) => n.endsWith(".json"))) editJson(path.join(dir, "review", n), false);
    const rubricHead = new RegExp(`^(## Rubric )(${alt})-`);
    edit(path.join(dir, "review", "pack", "pack.md"), (t) => lineMap(t, (l) => l.replace(rubricHead, (_m, h, o) => `${h}${newOf(o)}-`)), note);
    edit(path.join(dir, "idea.md"), fixIdea(false), note);
  }

  // ---- 5. library metadata ----
  const facet = (t: string) =>
    Object.entries(map).reduce(
      (s, [o, n]) =>
        s
          .replace(new RegExp(`(?<![\\w-])brand-${esc(o.toLowerCase())}(?![\\w-])`, "g"), `brand-${n.toLowerCase()}`)
          .replace(new RegExp(`(?<!\\w)adapt_brand_${esc(o.toLowerCase())}\\b`, "g"), `adapt_brand_${n.toLowerCase()}`),
      t,
    );
  const idTok = new RegExp(`(?<![\\w-])(${alt})(?![\\w-])`, "g");
  const listItem = new RegExp(`^(\\s*-\\s*["']?)(${alt})(["']?\\s*(?:#.*)?)$`);
  const inline = /^(\s*brands:\s*\[)([^\]]*)(\].*)$/;
  const researchBrand = new RegExp(`^(\\s+brand:\\s*)(["']?)(${alt})\\2\\s*$`);
  const researchTitle = new RegExp(`(What(?:'|'')s working, )Brand (${alt}), `);
  const fixMeta = (t: string) => {
    const research = /^kind:\s*["']?research["']?\s*$/m.test(t);
    let inBrands = false;
    return lineMap(t, (line) => {
      let l = line;
      const im = l.match(inline);
      if (im) l = im[1] + im[2].replace(idTok, (o) => newOf(o)) + im[3];
      else if (/^\s*brands:\s*$/.test(l)) inBrands = true;
      else if (inBrands) {
        const m = l.match(listItem);
        if (m) l = m[1] + newOf(m[2]) + m[3];
        else if (!/^\s*(-|#|$)/.test(l)) inBrands = false;
      }
      l = facet(l);
      if (research) {
        l = l.replace(researchBrand, (_m, k, q, o) => `${k}${q}${newOf(o)}${q}`);
        l = l.replace(researchTitle, (_m, h, o) => `${h}${newOf(o)}, `);
      }
      return l;
    });
  };
  for (const f of walk(libraryDir, (full) => skipRoot(full) || path.basename(full) === ".index")) {
    if (f.endsWith(".meta.yaml")) edit(f, fixMeta, libNote);
  }
  edit(path.join(libraryDir, "taxonomy.yaml"), facet, libNote);
  // Release copies waiting for the person to merge (.studio/merge) get the same edits, so merging one brings no old id back.
  const mergeLib = path.join(home, ".studio", "merge", "library");
  for (const f of walk(mergeLib, () => false)) if (f.endsWith(".meta.yaml")) edit(f, fixMeta, note);
  edit(path.join(mergeLib, "taxonomy.yaml"), facet, note);

  // ---- 6. rubrics ----
  const rubricLine = new RegExp(`^((?:name|rubric):\\s*["']?)(${alt})(-[\\w-]+["']?\\s*)$`);
  const rubricBrand = new RegExp(`^(brand:\\s*)(["']?)(${alt})\\2\\s*$`);
  // The header comment too, so a rubric the person never edited matches the one a release ships.
  const rubricHeader = new RegExp(`^(# Rubric v\\d+: )Brand (${alt}) `);
  const fixRubric = (t: string) =>
    lineMap(t, (l) =>
      l
        .replace(rubricHeader, (_m, h, o) => `${h}${newOf(o)} `)
        .replace(rubricLine, (_m, k, o, rest) => `${k}${newOf(o)}${rest}`)
        .replace(rubricBrand, (_m, k, q, o) => `${k}${q}${newOf(o)}${q}`),
    );
  const oldPrefix = new RegExp(`^(${alt})-(.+)$`);
  const rubricsDir = path.join(libraryDir, "rubrics");
  for (const dir of [rubricsDir, path.join(rubricsDir, "history"), path.join(rubricsDir, "proposals"), path.join(mergeLib, "rubrics")]) {
    for (const n of ls(dir)) {
      const m = n.match(oldPrefix);
      const from = path.join(dir, n);
      if (!m || !statSync(from).isFile()) continue;
      const to = path.join(dir, `${newOf(m[1])}-${m[2]}`);
      writeFileSync(to, fixRubric(readFileSync(from, "utf8"))); // the old file wins over a shipped copy
      rmSync(from);
      libraryChanged = true;
      changes.push(`${rel(from)} -> ${rel(to)}`);
    }
  }
  // The update state lists those merge copies by path; follow the renamed rubrics.
  const pendingRe = new RegExp(`(^|/)rubrics/(${alt})-`);
  editJson(path.join(home, ".studio", "update-state.json"), false, note, (o) => {
    let changed = false;
    for (const p of Array.isArray(o?.pending) ? o.pending : []) {
      for (const k of ["path", "copy"]) {
        const v = typeof p[k] === "string" ? p[k].replace(pendingRe, (_m: string, a: string, b: string) => `${a}rubrics/${newOf(b)}-`) : p[k];
        if (v !== p[k]) (p[k] = v), (changed = true);
      }
    }
    return changed;
  });

  // ---- 7. lessons ----
  const lessons = path.join(libraryDir, "lessons");
  for (const n of ls(lessons).filter((n) => n.endsWith(".jsonl"))) {
    edit(
      path.join(lessons, n),
      (t) =>
        lineMap(t, (l) => {
          if (!l.trim()) return l;
          try {
            const o = JSON.parse(l);
            if (!isOld(o?.brand)) return l;
            o.brand = newOf(o.brand);
            return JSON.stringify(o);
          } catch {
            return l;
          }
        }),
      libNote,
    );
  }
  for (const [old, nw] of Object.entries(map)) {
    const from = path.join(lessons, `${old.toLowerCase()}.md`);
    const to = path.join(lessons, `${nw.toLowerCase()}.md`);
    if (existsSync(from) && !existsSync(to) && from.toLowerCase() !== to.toLowerCase()) {
      renameSync(from, to);
      libraryChanged = true;
      changes.push(`${rel(from)} -> ${rel(to)}`);
    }
  }

  // ---- 8. the library index rebuilds on next start ----
  if (libraryChanged) {
    try {
      rmSync(cfg.indexFile, { force: true });
    } catch {
      /* ignore */
    }
  }
  return changes;
}
