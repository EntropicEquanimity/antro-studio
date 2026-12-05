// Plain-language labels. The pipeline's own words never reach the screen.
export const STAGE_LABEL: Record<string, string> = {
  ideate: "Idea", brief: "Plan", research: "Research", script: "Script", record: "Record",
  assemble: "Edit", preview: "Preview", review: "Quality check", package: "Posts", handoff: "Send to antro",
};

export const stageLabel = (s: string) => STAGE_LABEL[s] ?? s;

export const DOC_LABEL: Record<string, string> = {
  idea: "Idea", brief: "Plan", research: "Research", script: "Script", recording: "Recording sheet", package: "Post text",
};

/** What the person should do now, per stage, when the project waits for them. */
export function askFor(stage: string, status: string): { title: string; action: string } {
  if (stage === "script") return { title: "The script is ready for your OK", action: "Read the script, fix anything you like, then approve." };
  if (stage === "review") return { title: "The video passed its quality check", action: "Watch it and approve it, or send it back with a note." };
  if (stage === "record") return { title: "Time to record", action: "Use the recording sheet (teleprompter) and add your clips." };
  return { title: `Waiting for you at ${stageLabel(stage).toLowerCase()}`, action: status === "awaiting_person" ? "Have a look and continue when ready." : "" };
}

export const FORMAT_LABEL: Record<string, string> = { short: "Short / Reel", long: "Long video", carousel: "Carousel" };

export function ago(iso?: string): string {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}

export function mmss(ms?: number): string {
  if (ms == null) return "";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
