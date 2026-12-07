import { promises as fs } from "node:fs";
import path from "node:path";
import type { ChatMessage, ChatOptions, FrameCritique, LlmVlmProvider } from "./types.js";

export interface OpenAiCompatOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
}

/**
 * OpenAI-compatible LLM + VLM client targeting local llama-server (Qwen4-35B-A3B),
 * Ollama, vLLM, or OpenRouter. Uses native Node fetch with zero extra dependencies.
 */
export class OpenAiCompatProvider implements LlmVlmProvider {
  readonly name = "openai-compat";
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(opts: OpenAiCompatOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.model = opts.model;
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  async health(): Promise<boolean> {
    try {
      const root = this.baseUrl.replace(/\/v1$/, "");
      const res = await fetch(`${root}/health`, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return true;
      const models = await fetch(`${this.baseUrl}/models`, { signal: AbortSignal.timeout(5000) });
      return models.ok;
    } catch {
      return false;
    }
  }

  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: opts.temperature ?? 0.4,
      max_tokens: opts.maxTokens ?? 1024,
    };
    if (opts.jsonMode) body.response_format = { type: "json_object" };
    if (opts.reasoningEffort) body.reasoning_effort = opts.reasoningEffort;

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`LLM request failed (${res.status}): ${errText.slice(0, 300)}`);
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("LLM returned empty content");
    return content.trim();
  }

  async critiqueFrame(imagePath: string, rubricPrompt: string): Promise<FrameCritique> {
    const dataUrl = await imageToDataUrl(imagePath);
    const system = [
      "You are a visual director and layout critic inspecting a rendered video frame.",
      "If a 6x6 coordinate grid (A1..F6) is overlaid, cite exact grid cells for any overlap, clipping, or framing issue.",
      'Return ONLY JSON: {"score": 1..5, "summary": "...", "issues": [{"cell": "B2", "problem": "...", "fix": "..."}]}',
    ].join(" ");

    const raw = await this.chat(
      [
        { role: "system", content: system },
        {
          role: "user",
          content: [
            { type: "text", text: rubricPrompt },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      { temperature: 0.2, maxTokens: 700, jsonMode: true, reasoningEffort: "low" },
    );

    const parsed = safeParseJson(raw);
    return {
      score: typeof parsed?.score === "number" ? parsed.score : 3,
      summary: typeof parsed?.summary === "string" ? parsed.summary : raw.slice(0, 240),
      issues: Array.isArray(parsed?.issues) ? parsed.issues : [],
      raw,
    };
  }

  async pickBestKeyframe(imagePaths: string[], description: string): Promise<{ bestIndex: number; reason: string }> {
    if (imagePaths.length === 0) throw new Error("pickBestKeyframe requires at least one image");
    if (imagePaths.length === 1) return { bestIndex: 0, reason: "only candidate" };

    const parts: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [
      {
        type: "text",
        text: `Compare these ${imagePaths.length} candidate keyframes (0-indexed) for the shot: "${description}". Return JSON: {"bestIndex": 0, "reason": "..."}`,
      },
    ];
    for (const p of imagePaths) {
      parts.push({ type: "image_url", image_url: { url: await imageToDataUrl(p) } });
    }

    const raw = await this.chat([{ role: "user", content: parts }], {
      temperature: 0.1,
      maxTokens: 300,
      jsonMode: true,
      reasoningEffort: "low",
    });
    const parsed = safeParseJson(raw);
    const idx = typeof parsed?.bestIndex === "number" ? Math.max(0, Math.min(imagePaths.length - 1, Math.round(parsed.bestIndex))) : 0;
    return { bestIndex: idx, reason: typeof parsed?.reason === "string" ? parsed.reason : raw.slice(0, 200) };
  }
}

async function imageToDataUrl(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
  return `data:${mime};base64,${buf.toString("base64")}`;
}

function safeParseJson(text: string): Record<string, any> | undefined {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}
