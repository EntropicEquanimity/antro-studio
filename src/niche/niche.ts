import { promises as fs } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { parseLanguage, type Language } from "../i18n/language.js";
import type { Clock } from "../util/clock.js";

/**
 * "What is this channel about?" One profile per brand, in niche/<brand>.yaml.
 * The studio only stores and shows it; the person's agent reads it (niche_get) before
 * brainstorming or looking for scripts. Plain words, no scoring, no AI here.
 */
export interface NicheProfile {
  brand: string;
  /** One sentence: what the channel is about. */
  niche: string;
  /** Who it is for. */
  audience: string;
  /** How it sounds: "dry, self-deprecating, quick". */
  tone: string;
  /** Languages the channel posts in. */
  languages: Language[];
  /** Channels (names or links) whose content is close to what this channel wants to be. */
  exampleChannels: string[];
  /** Optional topic lanes, mostly for the open brand ("retro tech", "space history"). */
  topics: string[];
  /** Anything else an agent should know: games in progress, things to avoid. */
  notes: string;
  updatedAt?: string;
  updatedBy?: string;
}

export type NicheInput = Partial<Omit<NicheProfile, "brand" | "updatedAt" | "updatedBy" | "languages">> & { languages?: string[] };

const EMPTY = { niche: "", audience: "", tone: "", languages: ["en"] as Language[], exampleChannels: [] as string[], topics: [] as string[], notes: "" };

/** Starting points shown until the person saves their own. EMG (EntropyMakethGameth) is the game dev channel. */
const SEEDS: Record<string, Partial<NicheProfile>> = {
  EMG: {
    niche: "Indie game dev progress and advertising for Entro's games. First game: Amateur Town, a cozy co-op city builder.",
    audience: "Players of cozy and city-building games, and other indie devs who follow along.",
    tone: "Friendly, funny, a bit self-deprecating. Short and punchy.",
    notes: "Games are made in Unity. Several games will post under Entro.",
  },
};

const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\n,]/) : []).map((x) => String(x).trim()).filter(Boolean);

export class Niche {
  constructor(private readonly dir: string, private readonly brands: () => string[], private readonly clock: Clock) {}

  /** The saved profile, or the starting point when nothing is saved yet (`saved` says which). */
  async get(brand: string): Promise<NicheProfile & { saved: boolean }> {
    this.check(brand);
    try {
      const raw = YAML.parse(await fs.readFile(this.file(brand), "utf8")) ?? {};
      return { ...this.normalize(brand, raw), updatedAt: raw.updatedAt, updatedBy: raw.updatedBy, saved: true };
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      return { ...this.normalize(brand, SEEDS[brand] ?? {}), saved: false };
    }
  }

  async list(): Promise<(NicheProfile & { saved: boolean })[]> {
    return Promise.all(this.brands().map((b) => this.get(b)));
  }

  /** Only the fields given change; the rest stay as they are. */
  async set(brand: string, patch: NicheInput, actor: string): Promise<NicheProfile & { saved: boolean }> {
    const cur = await this.get(brand);
    const next = this.normalize(brand, { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
    const out = { ...next, updatedAt: this.clock.now().toISOString(), updatedBy: actor };
    const { brand: _b, ...data } = out;
    await fs.mkdir(this.dir, { recursive: true });
    const f = this.file(brand);
    await fs.writeFile(`${f}.tmp`, YAML.stringify(data), "utf8");
    await fs.rename(`${f}.tmp`, f);
    return { ...out, saved: true };
  }

  private normalize(brand: string, raw: any): NicheProfile {
    const langs = list(raw.languages).map((l) => parseLanguage(l));
    return {
      brand,
      niche: String(raw.niche ?? EMPTY.niche).trim(),
      audience: String(raw.audience ?? EMPTY.audience).trim(),
      tone: String(raw.tone ?? EMPTY.tone).trim(),
      languages: langs.length ? [...new Set(langs)] : [...EMPTY.languages],
      exampleChannels: list(raw.exampleChannels),
      topics: list(raw.topics),
      notes: String(raw.notes ?? EMPTY.notes).trim(),
    };
  }

  private check(brand: string): void {
    if (!this.brands().includes(brand)) throw Object.assign(new Error(`unknown brand ${brand}; known: ${this.brands().join(", ")}`), { code: "unknown_brand" });
  }

  private file(brand: string): string {
    this.check(brand);
    if (!/^[\w.-]+$/.test(brand)) throw new Error(`bad brand name ${brand}`);
    return path.join(this.dir, `${brand}.yaml`);
  }
}
