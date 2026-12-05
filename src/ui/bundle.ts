import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import type { WebAssets } from "./assets.js";

/** Bundle web/main.tsx and web/style.css into memory (or files, for releases). */
export async function buildWeb(root: string, outdir?: string): Promise<WebAssets> {
  const web = path.join(root, "web");
  const r = await build({
    entryPoints: { app: path.join(web, "main.tsx") },
    bundle: true, minify: Boolean(outdir), format: "esm", target: "es2022", jsx: "automatic", loader: { ".svg": "dataurl", ".png": "dataurl" },
    outdir: outdir ?? path.join(root, ".cache", "web"), write: Boolean(outdir),
    define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = r.outputFiles?.find((f) => f.path.endsWith(".js"))?.text ?? (outdir ? readFileSync(path.join(outdir, "app.js"), "utf8") : "");
  const css = ["style.css", "visuals.css"].map((f) => readFileSync(path.join(web, f), "utf8")).join("\n");
  return { html: readFileSync(path.join(web, "index.html"), "utf8"), js, css };
}
