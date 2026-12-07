import { promises as fs } from "node:fs";
import path from "node:path";
import type { FormatName } from "../timeline/types.js";
import {
  storyboardSchema,
  timelineOverridesSchema,
  type Storyboard,
  type TimelineOverrides,
} from "./types.js";

export function createEmptyStoryboard(project: string, format: FormatName, nowIso: string): Storyboard {
  return {
    version: 1,
    project,
    format,
    aspectRatio: format === "long" ? "16:9" : "9:16",
    characters: [],
    scenes: [],
    updatedAt: nowIso,
  };
}

export function createEmptyOverrides(project: string, nowIso: string): TimelineOverrides {
  return {
    version: 1,
    project,
    shots: {},
    updatedAt: nowIso,
  };
}

async function writeAtomicJson(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.rename(tmp, file);
}

export class StoryboardStore {
  constructor(private readonly projectFolder: (id: string) => string) {}

  storyboardPath(id: string): string {
    return path.join(this.projectFolder(id), "storyboard.json");
  }

  overridesPath(id: string): string {
    return path.join(this.projectFolder(id), "overrides.json");
  }

  shotDir(id: string, shotId: string): string {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(shotId)) {
      throw new Error(`invalid shotId: ${shotId}`);
    }
    const root = path.resolve(this.projectFolder(id), "shots");
    const target = path.resolve(root, shotId);
    if (!target.startsWith(root + path.sep)) {
      throw new Error(`shotId escapes shots directory: ${shotId}`);
    }
    return target;
  }

  async readStoryboard(id: string): Promise<Storyboard | undefined> {
    try {
      const raw = JSON.parse(await fs.readFile(this.storyboardPath(id), "utf8"));
      return storyboardSchema.parse(raw) as Storyboard;
    } catch (e: any) {
      if (e.code === "ENOENT") return undefined;
      throw e;
    }
  }

  async writeStoryboard(id: string, sb: Storyboard): Promise<string> {
    const validated = storyboardSchema.parse({ ...sb, project: id }) as Storyboard;
    const file = this.storyboardPath(id);
    await writeAtomicJson(file, validated);
    for (const scene of validated.scenes) {
      for (const shot of scene.shots) {
        await fs.mkdir(this.shotDir(id, shot.id), { recursive: true });
      }
    }
    return file;
  }

  async readOverrides(id: string, nowIso: string): Promise<TimelineOverrides> {
    try {
      const raw = JSON.parse(await fs.readFile(this.overridesPath(id), "utf8"));
      return timelineOverridesSchema.parse(raw) as TimelineOverrides;
    } catch (e: any) {
      if (e.code === "ENOENT") return createEmptyOverrides(id, nowIso);
      throw e;
    }
  }

  async writeOverrides(id: string, ov: TimelineOverrides): Promise<string> {
    const validated = timelineOverridesSchema.parse({ ...ov, project: id }) as TimelineOverrides;
    const file = this.overridesPath(id);
    await writeAtomicJson(file, validated);
    return file;
  }
}
