// Client for the local VoiceStudio backend (an OpenAI-compatible speech server running on this PC).
// It makes narrator voices from a short recording of a voice, and speaks script lines in them.
import { promises as fs } from "node:fs";
import path from "node:path";
import { ProjectError } from "../projects/projects.js";

export interface VoiceStudioOptions {
  url: string;
  model: string;
  /** Tests pass a fake. */
  fetch?: typeof fetch;
  /** Longest wait for one spoken line. */
  speakTimeoutMs?: number;
}

export interface VoiceStudioProfile {
  id: string;
  name: string;
  language?: string;
}

export const START_HELP = "Press Start VoiceStudio in the Narrator panel and wait a minute (or run tools\\voicestudio-start.ps1 in a PowerShell window), then try again.";

export class VoiceStudioClient {
  private readonly base: string;
  private readonly f: typeof fetch;

  constructor(private readonly o: VoiceStudioOptions) {
    this.base = o.url.replace(/\/+$/, "");
    this.f = o.fetch ?? ((...a) => fetch(...a));
  }

  private async call(route: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
    let res: Response;
    try {
      res = await this.f(`${this.base}${route}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e: any) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new ProjectError("voicestudio_slow", "VoiceStudio took too long to answer. It may be busy with another voice; wait a moment and try again.");
      throw new ProjectError("voicestudio_down", `VoiceStudio is not running. ${START_HELP}`);
    }
    if (res.ok) return res;
    const detail = await errorDetail(res);
    if (res.status === 503) throw new ProjectError("voicestudio_starting", "VoiceStudio is still starting up. Wait a minute and try again.");
    if (res.status === 404) throw new ProjectError("voicestudio_no_voice", "VoiceStudio does not have that voice any more. Make the narrator again from one of your takes.");
    throw new ProjectError("voicestudio_error", `VoiceStudio could not do that${detail ? `: ${detail}` : ` (error ${res.status})`}.`);
  }

  /** Resolves when VoiceStudio is up and ready, otherwise explains what to do. */
  async health(): Promise<{ status: "ok" }> {
    const res = await this.call("/health");
    const body: any = await res.json().catch(() => ({}));
    if (body?.status && body.status !== "ok") throw new ProjectError("voicestudio_starting", "VoiceStudio is still starting up. Wait a minute and try again.");
    return { status: "ok" };
  }

  async listProfiles(): Promise<VoiceStudioProfile[]> {
    const body: any = await (await this.call("/profiles")).json();
    const list: any[] = Array.isArray(body) ? body : Array.isArray(body?.profiles) ? body.profiles : [];
    return list.map((p) => ({ id: String(p.id), name: String(p.name ?? p.id), language: p.language ? String(p.language) : undefined }));
  }

  /** Makes a voice profile from a short recording and the words said in it. */
  async createClone(i: { name: string; language: string; refText: string; refFile: string }): Promise<VoiceStudioProfile> {
    const bytes = await fs.readFile(i.refFile).catch(() => {
      throw new ProjectError("no_take_file", "That take's audio file is missing. Record the line again first.");
    });
    const form = new FormData();
    form.set("name", i.name);
    form.set("kind", "clone");
    form.set("language", i.language);
    form.set("ref_text", i.refText);
    form.set("ref_audio", new Blob([new Uint8Array(bytes)], { type: "audio/wav" }), path.basename(i.refFile));
    const body: any = await (await this.call("/profiles", { method: "POST", body: form }, 120_000)).json();
    if (!body?.id) throw new ProjectError("voicestudio_error", "VoiceStudio did not return the new voice. Try again.");
    return { id: String(body.id), name: String(body.name ?? i.name), language: body.language ? String(body.language) : undefined };
  }

  async deleteProfile(id: string): Promise<void> {
    await this.call(`/profiles/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  /** Speaks the text in a voice profile; returns WAV bytes. */
  async speak(i: { text: string; profileId: string }): Promise<Buffer> {
    if (!i.text.trim()) throw new ProjectError("empty_line", "This line has no words to speak.");
    if (i.text.length > 4096) throw new ProjectError("line_too_long", "This line is too long to speak in one go (over 4096 characters). Split it into shorter lines.");
    const res = await this.call(
      "/v1/audio/speech",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: this.o.model, input: i.text, voice: i.profileId, response_format: "wav" }) },
      this.o.speakTimeoutMs ?? 300_000,
    );
    const out = Buffer.from(await res.arrayBuffer());
    if (out.length < 64 || out.toString("ascii", 0, 4) !== "RIFF") throw new ProjectError("voicestudio_error", "VoiceStudio sent back something that is not audio. Try the line again.");
    return out;
  }
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const j = JSON.parse(text);
    const d = j?.detail ?? j?.error?.message ?? j?.message;
    return typeof d === "string" ? d.slice(0, 200) : "";
  } catch {
    return text.slice(0, 200).trim();
  }
}
