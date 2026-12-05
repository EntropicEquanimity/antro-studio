/** A small local LLM (Ollama) for cheap jobs: tag suggestions, summaries. Claude does scripting and judging. */
export interface LocalLlm {
  status(): Promise<{ running: boolean; model: string; installed: boolean; models: string[]; error?: string }>;
  generate(prompt: string, o?: { json?: boolean; timeoutMs?: number }): Promise<string>;
}

export class Ollama implements LocalLlm {
  constructor(private readonly url: string, private readonly model: string, private readonly fetchFn: typeof fetch = fetch) {}

  async status() {
    try {
      const res = await this.fetchFn(`${this.url}/api/tags`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const models: string[] = ((await res.json()) as any).models?.map((m: any) => String(m.name)) ?? [];
      const installed = Boolean(this.model) && models.some((m) => m === this.model || m.split(":")[0] === this.model);
      return { running: true, model: this.model, installed, models };
    } catch (e: any) {
      return { running: false, model: this.model, installed: false, models: [], error: e.message };
    }
  }

  async generate(prompt: string, o: { json?: boolean; timeoutMs?: number } = {}): Promise<string> {
    if (!this.model) throw new Error("no local model configured (ollama.model in studio.yaml)");
    const res = await this.fetchFn(`${this.url}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: this.model, prompt, stream: false, ...(o.json ? { format: "json" } : {}) }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 120_000),
    });
    if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return String(((await res.json()) as any).response ?? "").trim();
  }
}

/** Ask the local model for tags and a one-line description of a library item. */
export async function suggestTags(llm: LocalLlm, item: { title: string; kind: string; description?: string; tags?: string[] }): Promise<{ tags: string[]; description: string }> {
  const prompt = `You tag items in a video editor's asset library.\nItem: ${item.kind} titled "${item.title}". ${item.description ?? ""} Existing tags: ${(item.tags ?? []).join(", ") || "none"}.\n` +
    `Answer with JSON only: {"tags": [up to 6 short lowercase tags], "description": "one plain sentence"}.`;
  const raw = await llm.generate(prompt, { json: true });
  try {
    const j = JSON.parse(raw);
    const tags = (Array.isArray(j.tags) ? j.tags : []).map((t: unknown) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 6);
    return { tags, description: String(j.description ?? "").trim() };
  } catch {
    return { tags: [], description: "" };
  }
}
