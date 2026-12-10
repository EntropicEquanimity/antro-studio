// Narrators: named voices made in VoiceStudio. Small metadata only (no audio) in library/narrators/narrators.json.
import { promises as fs } from "node:fs";
import path from "node:path";
import { ProjectError } from "../projects/projects.js";
import { slug } from "../util/ids.js";

export interface Narrator {
  /** Short name used on the command line and in the page, e.g. "my-voice". */
  id: string;
  name: string;
  /** The voice profile inside VoiceStudio. */
  profileId: string;
  language: string;
  createdAt: string;
}

export interface NarratorList {
  narrators: Narrator[];
  defaultId?: string;
}

export class NarratorStore {
  constructor(private readonly o: { libraryDir: string; now?: () => Date }) {}

  private get file() {
    return path.join(this.o.libraryDir, "narrators", "narrators.json");
  }

  private async load(): Promise<NarratorList> {
    try {
      const j = JSON.parse(await fs.readFile(this.file, "utf8"));
      return { narrators: Array.isArray(j.narrators) ? j.narrators : [], defaultId: j.defaultId || undefined };
    } catch {
      return { narrators: [] };
    }
  }

  private async save(s: NarratorList) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(s, null, 2), "utf8");
    await fs.rename(`${this.file}.tmp`, this.file);
  }

  list(): Promise<NarratorList> {
    return this.load();
  }

  /** Finds a narrator by id or by name (any case). */
  async get(idOrName: string): Promise<Narrator> {
    const s = await this.load();
    const q = idOrName.trim().toLowerCase();
    const n = s.narrators.find((x) => x.id === q || x.name.toLowerCase() === q);
    if (!n) throw new ProjectError("no_such_narrator", `there is no narrator called ${idOrName}`);
    return n;
  }

  async add(i: { name: string; profileId: string; language: string }): Promise<Narrator> {
    const name = i.name.trim();
    if (!name) throw new ProjectError("bad_narrator", "give the narrator a name");
    const s = await this.load();
    const base = slug(name) || "narrator";
    let id = base;
    for (let k = 2; s.narrators.some((x) => x.id === id); k++) id = `${base}-${k}`;
    const n: Narrator = { id, name, profileId: i.profileId, language: i.language, createdAt: (this.o.now?.() ?? new Date()).toISOString() };
    s.narrators.push(n);
    await this.save(s);
    return n;
  }

  async remove(id: string): Promise<Narrator> {
    const s = await this.load();
    const n = s.narrators.find((x) => x.id === id);
    if (!n) throw new ProjectError("no_such_narrator", `there is no narrator called ${id}`);
    s.narrators = s.narrators.filter((x) => x.id !== id);
    if (s.defaultId === id) s.defaultId = undefined;
    await this.save(s);
    return n;
  }

  /** undefined clears the default (back to recording yourself). */
  async setDefault(id: string | undefined): Promise<NarratorList> {
    const s = await this.load();
    if (id && !s.narrators.some((x) => x.id === id)) throw new ProjectError("no_such_narrator", `there is no narrator called ${id}`);
    s.defaultId = id || undefined;
    await this.save(s);
    return s;
  }
}
