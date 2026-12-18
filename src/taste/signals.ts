import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import type { Clock } from "../util/clock.js";
import { slug } from "../util/ids.js";
import type { Verdict } from "./rubric.js";

export interface AbOption {
  key: string;
  label: string;
  /** The actual choice: hook text, music asset id, thumbnail file, ... */
  value: string;
}

export interface AbChoice {
  n: number;
  topic: string;
  question: string;
  options: AbOption[];
  createdAt: string;
  createdBy: string;
  pick?: { key: string; reason?: string; at: string };
}

export interface PickRecord {
  at: string;
  project: string;
  brand: string;
  topic: string;
  chosen: string;
  rejected: string[];
  reason?: string;
}

export interface AgreementRecord {
  at: string;
  project: string;
  brand: string;
  round: number;
  judge: Verdict;
  person: "approved" | "sent_back";
  agreed: boolean;
}

export interface AgreementStats {
  brand: string;
  total: number;
  agreed: number;
  rate: number | null;
  last10Rate: number | null;
  /** True when the judge disagrees with the person too often: review the rubric (spec 5.3). */
  flag: boolean;
}

export interface ScriptSignal {
  at: string;
  project: string;
  brand: string;
  /** Titles of the options on offer and the one picked, so "which kind of script wins" can be learned. */
  options: string[];
  picked: string;
  hook?: string;
  style?: string;
  /** True when the person changed the text before using it. */
  edited: boolean;
  note?: string;
  actor: string;
}

export interface IdeaSignal {
  at: string;
  idea: string;
  brand: string;
  title: string;
  angle?: string;
  hooks: string[];
  verdict: "keep" | "drop" | "more" | "make";
  note?: string;
  actor: string;
}

export interface LessonsUpdate {
  at: string;
  brand: string;
  chars: number;
}

/**
 * Taste signals (spec 5.1 layers 4-5, 5.3): A/B picks, judge-person agreement, hand edits and
 * the lessons file. Logs are JSON lines in library/lessons/, versioned with the library.
 */
export class TasteSignals {
  constructor(
    private readonly libraryDir: string,
    private readonly projectFolder: (id: string) => string,
    private readonly clock: Clock,
  ) {}

  private get dir() {
    return path.join(this.libraryDir, "lessons");
  }

  // ------------------------------------------------------------ A/B picks

  async abCreate(project: string, c: { topic: string; question: string; options: { label: string; value: string }[] }, actor: string): Promise<AbChoice> {
    if (c.options.length < 2 || c.options.length > 4) throw Object.assign(new Error("give 2 to 4 options"), { code: "bad_ab" });
    const list = await this.abList(project);
    const choice: AbChoice = {
      n: list.length + 1,
      topic: c.topic,
      question: c.question,
      options: c.options.map((o, k) => ({ key: "ABCD"[k], ...o })),
      createdAt: this.clock.now().toISOString(),
      createdBy: actor,
    };
    await this.saveAb(project, choice);
    return choice;
  }

  async abList(project: string): Promise<AbChoice[]> {
    const dir = path.join(this.projectFolder(project), "ab");
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort();
    return Promise.all(names.map(async (n) => JSON.parse(await fs.readFile(path.join(dir, n), "utf8")) as AbChoice));
  }

  /** The person's pick, logged for the judge and the lessons. */
  async abPick(project: string, brand: string, n: number, key: string, reason?: string): Promise<AbChoice> {
    const choice = (await this.abList(project)).find((c) => c.n === n);
    if (!choice) throw Object.assign(new Error(`no A/B choice ${n} in ${project}`), { code: "not_found" });
    const opt = choice.options.find((o) => o.key === key.toUpperCase());
    if (!opt) throw Object.assign(new Error(`no option ${key}; options ${choice.options.map((o) => o.key).join(", ")}`), { code: "bad_ab" });
    const at = this.clock.now().toISOString();
    choice.pick = { key: opt.key, reason, at };
    await this.saveAb(project, choice);
    await this.append<PickRecord>("picks.jsonl", {
      at, project, brand, topic: choice.topic, chosen: opt.value,
      rejected: choice.options.filter((o) => o !== opt).map((o) => o.value), ...(reason ? { reason } : {}),
    });
    return choice;
  }

  /** The picked value of the latest A/B on a topic, if the person picked. */
  async picked(project: string, topic: string): Promise<string | undefined> {
    const c = (await this.abList(project)).filter((x) => x.topic === topic && x.pick).at(-1);
    return c?.options.find((o) => o.key === c.pick!.key)?.value;
  }

  picks(brand?: string, limit = 20): Promise<PickRecord[]> {
    return this.read<PickRecord>("picks.jsonl").then((xs) => xs.filter((x) => !brand || x.brand === brand).slice(-limit));
  }

  private async saveAb(project: string, c: AbChoice): Promise<void> {
    const dir = path.join(this.projectFolder(project), "ab");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${String(c.n).padStart(2, "0")}-${slug(c.topic) || "choice"}.json`), JSON.stringify(c, null, 2) + "\n", "utf8");
  }

  // ------------------------------------------------------------ judge agreement

  async recordAgreement(r: Omit<AgreementRecord, "at" | "agreed">): Promise<AgreementRecord> {
    const agreed = r.judge === "pass" ? r.person === "approved" : r.person === "sent_back";
    const rec = { at: this.clock.now().toISOString(), ...r, agreed };
    await this.append("agreement.jsonl", rec);
    return rec;
  }

  async agreement(): Promise<AgreementStats[]> {
    const all = await this.read<AgreementRecord>("agreement.jsonl");
    const brands = [...new Set(all.map((r) => r.brand))].sort();
    return brands.map((brand) => {
      const xs = all.filter((r) => r.brand === brand);
      const last = xs.slice(-10);
      const rate = xs.length ? xs.filter((r) => r.agreed).length / xs.length : null;
      const last10Rate = last.length ? last.filter((r) => r.agreed).length / last.length : null;
      return { brand, total: xs.length, agreed: xs.filter((r) => r.agreed).length, rate, last10Rate, flag: last.length >= 5 && (last10Rate ?? 1) < 0.7 };
    });
  }

  /** Every judge-versus-person decision, oldest first (for trend pictures). */
  agreementLog(brand?: string): Promise<AgreementRecord[]> {
    return this.read<AgreementRecord>("agreement.jsonl").then((xs) => xs.filter((x) => !brand || x.brand === brand));
  }

  disagreements(brand?: string, limit = 10): Promise<AgreementRecord[]> {
    return this.read<AgreementRecord>("agreement.jsonl").then((xs) => xs.filter((x) => !x.agreed && (!brand || x.brand === brand)).slice(-limit));
  }

  // ------------------------------------------------------------ idea verdicts

  /** Keep, drop, more-like-this and make-a-video on idea cards: raw material for the lessons. */
  async ideaSignal(r: Omit<IdeaSignal, "at">): Promise<IdeaSignal> {
    const rec = { at: this.clock.now().toISOString(), ...r };
    await this.append("ideas.jsonl", rec);
    return rec;
  }

  async scriptSignal(r: Omit<ScriptSignal, "at">): Promise<ScriptSignal> {
    const rec = { at: this.clock.now().toISOString(), ...r };
    await this.append("scripts.jsonl", rec);
    return rec;
  }

  scriptSignals(brand?: string, limit = 50): Promise<ScriptSignal[]> {
    return this.read<ScriptSignal>("scripts.jsonl").then((xs) => xs.filter((x) => !brand || x.brand === brand).slice(-limit));
  }

  ideaSignals(brand?: string, limit = 50): Promise<IdeaSignal[]> {
    return this.read<IdeaSignal>("ideas.jsonl").then((xs) => xs.filter((x) => !brand || x.brand === brand).slice(-limit));
  }

  // ------------------------------------------------------------ lessons and rubric proposals

  lessonsFile(brand: string): string {
    return path.join(this.dir, `${slug(brand) || "all"}.md`);
  }

  async lessons(brand: string): Promise<string | undefined> {
    return fs.readFile(this.lessonsFile(brand), "utf8").catch(() => undefined);
  }

  async writeLessons(brand: string, text: string): Promise<string> {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(this.lessonsFile(brand), text.endsWith("\n") ? text : text + "\n", "utf8");
    await this.append<LessonsUpdate>("lessons-updates.jsonl", { at: this.clock.now().toISOString(), brand, chars: text.length });
    return this.lessonsFile(brand);
  }

  /** When each brand's lessons were rewritten, oldest first (for before-and-after agreement). */
  lessonsUpdates(brand?: string): Promise<LessonsUpdate[]> {
    return this.read<LessonsUpdate>("lessons-updates.jsonl").then((xs) => xs.filter((x) => !brand || x.brand === brand));
  }

  /** Agents never edit a rubric; they leave a proposal for the person. */
  async proposeRubricChange(rubric: string, title: string, body: string, actor: string): Promise<string> {
    const dir = path.join(this.libraryDir, "rubrics", "proposals");
    await fs.mkdir(dir, { recursive: true });
    const now = this.clock.now().toISOString();
    const file = path.join(dir, `${now.slice(0, 10)}-${slug(rubric)}-${slug(title) || "change"}.md`);
    await fs.writeFile(file, `# Proposal for ${rubric}: ${title}\n\nBy ${actor}, ${now}. Accept by editing the rubric (bump its version); reject by deleting this file.\n\n${body.trim()}\n`, "utf8");
    return file;
  }

  // ------------------------------------------------------------ hand edits

  /** Person versions in a project's document history, each with the agent version before it. */
  async handEdits(projectIds: string[]): Promise<{ project: string; doc: string; before?: string; after: string }[]> {
    const out: { project: string; doc: string; before?: string; after: string }[] = [];
    for (const id of projectIds) {
      const hist = path.join(this.projectFolder(id), "history");
      if (!existsSync(hist)) continue;
      for (const doc of await fs.readdir(hist)) {
        const files = (await fs.readdir(path.join(hist, doc))).filter((f) => f.endsWith(".md")).sort();
        files.forEach((f, k) => {
          if (/-person\.md$/.test(f)) out.push({ project: id, doc, before: k ? path.join(hist, doc, files[k - 1]) : undefined, after: path.join(hist, doc, f) });
        });
      }
    }
    return out;
  }

  // ------------------------------------------------------------ helpers

  private async append<T>(file: string, rec: T): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.appendFile(path.join(this.dir, file), JSON.stringify(rec) + "\n", "utf8");
  }

  private async read<T>(file: string): Promise<T[]> {
    const text = await fs.readFile(path.join(this.dir, file), "utf8").catch(() => "");
    return text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as T);
  }
}
