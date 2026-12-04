import { existsSync, readFileSync } from "node:fs";
import YAML from "yaml";
import type { Facets } from "./types.js";

/**
 * The fixed vocabulary for facets (library/taxonomy.yaml). Sorting and grouping only work
 * when everyone uses the same words, so values outside it are reported, never silently kept.
 * Agents may propose a new value; it becomes valid when the person adds it to the file.
 */
export class Taxonomy {
  constructor(
    readonly facets: ReadonlyMap<string, ReadonlySet<string>>,
    /** Facets whose values are ids of library assets of a kind, e.g. style -> "style". */
    readonly idFacets: ReadonlyMap<string, string> = new Map(),
  ) {}

  static load(file: string): Taxonomy {
    if (!existsSync(file)) return new Taxonomy(new Map());
    const raw = (YAML.parse(readFileSync(file, "utf8")) ?? {}) as Record<string, unknown>;
    const m = new Map<string, Set<string>>();
    const ids = new Map<string, string>();
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v)) m.set(k, new Set(v.map((x) => String(x).toLowerCase())));
      else if (typeof v === "string" && v.startsWith("@")) ids.set(k, v.slice(1));
    }
    return new Taxonomy(m, ids);
  }

  /** Every facet or value not in the vocabulary. An empty list means valid. */
  check(facets: Facets, idExists: (id: string) => boolean = () => true): Violation[] {
    const out: Violation[] = [];
    for (const [k, vals] of Object.entries(facets)) {
      if (this.idFacets.has(k)) {
        for (const v of vals) if (!idExists(v)) out.push({ facet: k, value: v, problem: "no such library entry" });
        continue;
      }
      const allowed = this.facets.get(k);
      if (!allowed) {
        out.push({ facet: k, problem: "unknown facet" });
        continue;
      }
      for (const v of vals) if (!allowed.has(v)) out.push({ facet: k, value: v, problem: "value not in vocabulary" });
    }
    return out;
  }

  values(facet: string): string[] {
    return [...(this.facets.get(facet) ?? [])];
  }
}

export interface Violation {
  facet: string;
  value?: string;
  problem: "unknown facet" | "value not in vocabulary" | "no such library entry";
}
