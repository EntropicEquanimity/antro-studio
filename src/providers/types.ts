// Pluggable provider interfaces for antro-studio (ViMax-inspired):
// swap local Qwen4-35B-A3B (llama-server), cloud APIs, ComfyUI, or Entro Code2Video per shot.

import os from "node:os";
import path from "node:path";
import type { Shot } from "../storyboard/types.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  /** Qwen4 thinking control: "off" | "low" | "high" | "xhigh". */
  reasoningEffort?: "off" | "low" | "high" | "xhigh";
}

export interface FrameCritique {
  score: number;
  summary: string;
  issues: Array<{ cell?: string; problem: string; fix: string }>;
  raw: string;
}

export interface LlmVlmProvider {
  readonly name: string;
  readonly model: string;
  health(): Promise<boolean>;
  chat(messages: ChatMessage[], opts?: ChatOptions): Promise<string>;
  critiqueFrame(imagePath: string, rubricPrompt: string): Promise<FrameCritique>;
  pickBestKeyframe(imagePaths: string[], description: string): Promise<{ bestIndex: number; reason: string }>;
}

export interface ShotRenderContext {
  projectId: string;
  projectDir: string;
  shotDir: string;
  width: number;
  height: number;
  fps: number;
}

export interface ShotRenderResult {
  /** Mount-relative path to rendered MP4 (e.g. "projects/<id>/shots/<shotId>/render.mp4"). */
  src: string;
  outputPath: string;
  keyframes?: string[];
}

export interface ShotProvider {
  readonly kind: string;
  renderShot(shot: Shot, ctx: ShotRenderContext): Promise<ShotRenderResult>;
}

export interface ProvidersConfig {
  llm: {
    baseUrl: string;
    model: string;
    apiKey?: string;
  };
  entro: {
    /** Path to Entro repo root or compiled entro.dll / entro.exe. */
    repoDir: string;
    dotnetBin: string;
    projectDir?: string;
    backend?: "auto" | "webgpu" | "null";
  };
}

export function defaultProvidersConfig(): ProvidersConfig {
  return {
    llm: {
      baseUrl: process.env.STUDIO_LLM_URL ?? "http://127.0.0.1:8080/v1",
      model: process.env.STUDIO_LLM_MODEL ?? "qwen4-35b-a3b",
      apiKey: process.env.STUDIO_LLM_API_KEY,
    },
    entro: {
      repoDir: process.env.ENTRO_REPO_DIR ?? "",
      dotnetBin: process.env.ENTRO_DOTNET_BIN ?? path.join(os.homedir(), ".dotnet", process.platform === "win32" ? "dotnet.exe" : "dotnet"),
      backend: "auto",
    },
  };
}
