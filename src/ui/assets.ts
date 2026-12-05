import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { appRoot } from "../update/build.js";

export interface WebAssets {
  html: string;
  js: string;
  css: string;
}

/**
 * The web app: a release ships it prebuilt in dist/ui (npm run build); a clone bundles web/ on the
 * fly with esbuild so `npm run studio -- ui` always shows the current code.
 */
export async function loadWebAssets(root = appRoot): Promise<WebAssets> {
  const built = path.join(root, "dist", "ui");
  if (existsSync(path.join(built, "app.js"))) {
    return { html: readFileSync(path.join(built, "index.html"), "utf8"), js: readFileSync(path.join(built, "app.js"), "utf8"), css: readFileSync(path.join(built, "app.css"), "utf8") };
  }
  const { buildWeb } = await import("./bundle.js");
  return buildWeb(root);
}
