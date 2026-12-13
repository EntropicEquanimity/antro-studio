import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renameBrandIds } from "./brand-ids.js";

/**
 * Data migrations: when a release changes a data format, it adds a step here. The new version
 * runs them (`studio update migrate`) during install, after the backup. An install that ran
 * one is rolled back by restoring the whole text backup, not only the shipped files.
 */
export interface Migration {
  to: number;
  title: string;
  run(home: string): Promise<void> | void;
}

export const MIGRATIONS: Migration[] = [
  { to: 2, title: "Rename brands A and B to EMG and BLS", run: (home) => renameBrandIds(home).then(() => {}) },
];
export const DATA_VERSION = MIGRATIONS.reduce((v, m) => Math.max(v, m.to), 1);

const file = (home: string) => path.join(home, ".studio", "data-version");

export function dataVersion(home: string): number {
  return existsSync(file(home)) ? Number(readFileSync(file(home), "utf8").trim()) || 1 : 1;
}

export async function migrate(home: string, steps = MIGRATIONS): Promise<{ from: number; to: number; ran: string[] }> {
  mkdirSync(path.dirname(file(home)), { recursive: true });
  const from = dataVersion(home);
  const ran: string[] = [];
  let v = from;
  for (const m of [...steps].sort((a, b) => a.to - b.to)) {
    if (m.to <= v) continue;
    await m.run(home);
    v = m.to;
    writeFileSync(file(home), String(v));
    ran.push(m.title);
  }
  if (!existsSync(file(home))) writeFileSync(file(home), String(v));
  return { from, to: v, ran };
}
