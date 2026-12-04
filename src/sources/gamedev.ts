import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface Commit {
  hash: string;
  date: string;
  subject: string;
  /** e.g. "3 files changed, 40 insertions(+), 12 deletions(-)" */
  stat?: string;
}

export interface RepoActivity {
  name: string;
  path: string;
  active: boolean;
  commits: Commit[];
}

/**
 * Brand A idea source: recent git history of the person's game projects.
 * Strictly read-only: only `git log` runs, with optional locks off so git writes nothing.
 * Repos are the given folders themselves or their children (two levels deep).
 */
export async function gameActivity(
  dirs: { path: string; active: boolean }[],
  o: { since: string; maxPerRepo?: number; git?: string },
): Promise<RepoActivity[]> {
  const out: RepoActivity[] = [];
  for (const d of dirs) {
    for (const repo of await findRepos(d.path)) {
      const commits = await log(repo, o.since, o.maxPerRepo ?? 40, o.git ?? "git").catch(() => []);
      if (commits.length) out.push({ name: path.basename(repo), path: repo, active: d.active, commits });
    }
  }
  return out.sort((a, b) => Number(b.active) - Number(a.active) || b.commits[0].date.localeCompare(a.commits[0].date));
}

async function findRepos(root: string, depth = 2): Promise<string[]> {
  if (!existsSync(root)) return [];
  if (existsSync(path.join(root, ".git"))) return [root];
  if (depth === 0) return [];
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const e of entries) {
    if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules" && e.name !== "Library") {
      found.push(...(await findRepos(path.join(root, e.name), depth - 1)));
    }
  }
  return found;
}

async function log(repo: string, since: string, max: number, git: string): Promise<Commit[]> {
  const { stdout } = await run(
    git,
    ["-c", "safe.directory=*", "-C", repo, "log", "--no-merges", `--since=${since}`, `-n${max}`, "--date=iso-strict",
      "--pretty=format:%x1e%H%x1f%ad%x1f%s", "--shortstat"],
    { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 16 * 1024 * 1024 },
  );
  return stdout
    .split("\x1e")
    .filter((c) => c.trim())
    .map((c) => {
      const [head, ...rest] = c.split("\n");
      const [hash, date, subject] = head.split("\x1f");
      const stat = rest.join(" ").trim();
      return { hash: hash.slice(0, 10), date, subject, ...(stat ? { stat } : {}) };
    });
}
