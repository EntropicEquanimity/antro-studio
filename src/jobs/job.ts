import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * The "Go" job: one durable checklist per video that an agent walks through without being told each step.
 * The studio does no AI itself, so the job is a plan plus a gate: the agent reads it, does the next step with the
 * usual tools, ticks it off, and the person only verifies the rough preview (or lets it pass after a veto window).
 */
export const STEP_KEYS = ["research", "script", "clips", "rough", "check", "voice", "final", "handoff"] as const;
export type StepKey = (typeof STEP_KEYS)[number];
export type StepStatus = "pending" | "done" | "skipped";

export const STEP_TITLES: Record<StepKey, string> = {
  research: "Research the niche",
  script: "Write the script",
  clips: "Pick and cut the clips",
  rough: "Build the rough preview",
  check: "You check the preview",
  voice: "Record the voiceover",
  final: "Make the final video",
  handoff: "Hand off to antro",
};

export interface JobStep { key: StepKey; title: string; status: StepStatus; note?: string; at?: string }

export type CheckStatus = "none" | "waiting" | "approved" | "vetoed";
export interface PreviewCheck {
  status: CheckStatus;
  requestedAt?: string;
  /** When a waiting preview passes by itself (auto brands only). */
  autoPassAt?: string;
  decidedAt?: string;
  /** "person" or "auto" */
  by?: string;
  note?: string;
}

export interface Job {
  topic: string;
  /** "default" lets the agent choose the style that fits; otherwise a style group or style name. */
  style: string;
  research: boolean;
  createdAt: string;
  steps: JobStep[];
  check: PreviewCheck;
}

export interface PreviewPolicy {
  /** ask: the person always decides. auto: passes unless vetoed within `vetoHours`. */
  pass: "ask" | "auto";
  vetoHours: number;
}

const file = (folder: string) => path.join(folder, "job.json");

export function newJob(o: { topic: string; style?: string; research?: boolean }, now: Date): Job {
  const research = !!o.research;
  return {
    topic: o.topic,
    style: o.style?.trim() || "default",
    research,
    createdAt: now.toISOString(),
    steps: STEP_KEYS.map((key) => ({ key, title: STEP_TITLES[key], status: key === "research" && !research ? "skipped" : "pending" })),
    check: { status: "none" },
  };
}

export async function readJob(folder: string): Promise<Job | undefined> {
  try {
    return JSON.parse(await fs.readFile(file(folder), "utf8")) as Job;
  } catch {
    return undefined;
  }
}

export async function writeJob(folder: string, j: Job): Promise<void> {
  await fs.writeFile(file(folder), JSON.stringify(j, null, 2));
}

/** The step the agent should do now: the first one still pending, unless the person's check is holding the job. */
export function nextStep(j: Job): JobStep | undefined {
  return j.steps.find((s) => s.status === "pending");
}

/** What the job is waiting on, in plain words. */
export function waitingOn(j: Job): "person-check" | "person-voice" | "person-review" | "agent" | "done" {
  const n = nextStep(j);
  if (!n) return "done";
  if (n.key === "check") return "person-check";
  if (n.key === "voice") return "person-voice";
  return "agent";
}

export function markStep(j: Job, key: StepKey, status: StepStatus, now: Date, note?: string): Job {
  const step = j.steps.find((s) => s.key === key);
  if (!step) throw new Error(`no step ${key}`);
  step.status = status;
  step.at = now.toISOString();
  if (note) step.note = note;
  return j;
}

/** The agent says the rough preview is ready: start the check, with an auto-pass deadline for auto brands. */
export function requestCheck(j: Job, policy: PreviewPolicy, now: Date): Job {
  markStep(j, "rough", "done", now);
  j.check = {
    status: "waiting",
    requestedAt: now.toISOString(),
    ...(policy.pass === "auto" ? { autoPassAt: new Date(now.getTime() + Math.max(1, policy.vetoHours) * 3_600_000).toISOString() } : {}),
  };
  return j;
}

/** Person decides, or the deadline passes. A veto sends the rough step back to the agent with the person's note. */
export function decide(j: Job, verdict: "approve" | "veto", by: "person" | "auto", now: Date, note?: string): Job {
  if (j.check.status !== "waiting") throw new Error("there is no preview waiting for a decision");
  const at = now.toISOString();
  if (verdict === "approve") {
    j.check = { ...j.check, status: "approved", decidedAt: at, by, ...(note ? { note } : {}) };
    markStep(j, "check", "done", now, by === "auto" ? "passed with no veto" : note);
  } else {
    j.check = { ...j.check, status: "vetoed", decidedAt: at, by, note };
    markStep(j, "rough", "pending", now, note);
  }
  return j;
}

/** Passes a waiting preview whose veto window has run out. Returns true if it changed the job. */
export function sweepAutoPass(j: Job, now: Date): boolean {
  if (j.check.status !== "waiting" || !j.check.autoPassAt) return false;
  if (new Date(j.check.autoPassAt).getTime() > now.getTime()) return false;
  decide(j, "approve", "auto", now);
  return true;
}

/** One paste-able brief: everything an agent needs to run the whole job with the studio tools. */
export function jobPrompt(projectId: string, j: Job, brand: string): string {
  return [
    `Make the video "${j.topic}" (project ${projectId}, brand ${brand}) from start to a finished video using the studio tools. Run the steps in order and tick each off with go_step. Do not wait for me between steps; I only check the rough preview.`,
    "",
    `Style: ${j.style === "default" ? "Default. You choose: use the style group that best matches the topic and the references in the library (see ref_groups / lib_search), and say which you chose." : j.style}`,
    j.research ? "1. Research: follow the studio-niche-research skill, save the report with research_set." : "1. Research: skipped.",
    "2. Script: follow studio-script. Write script.md, run the checks, make the recording sheet.",
    "3. Clips: add the game clips with media_add (role capture); the person's clip folder is in the brief or idea.",
    "4. Rough preview: run assemble_rough, then render preview. Captions, cuts, music, SFX and the hook title must all be done; only the voice is missing. If assemble_rough returns a warning (for example no music because no track is publishable), do not hide it: tell me in plain words. Then call go_ready_for_check.",
    "5. STOP. The person checks the rough preview (or it passes by itself if they allowed that). Read go_get: continue only when check is approved. If vetoed, read the note, fix it, and call go_ready_for_check again.",
    "6. Voice: the person records the lines as clip cards. When voice.wav exists, run transcribe and assemble, render the preview, and run studio-review (the judge). The person then approves at the Review gate; only after that render the final, then run studio-package and handoff.",
    "",
    "You never approve the check yourself. Tell me in plain words what you chose and anything you were unsure about.",
  ].join("\n");
}
