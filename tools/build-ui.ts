// Bundles the web app into dist/ui for releases (run by npm run build).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWeb } from "../src/ui/bundle.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "dist", "ui");
mkdirSync(out, { recursive: true });
const a = await buildWeb(root, out);
writeFileSync(path.join(out, "index.html"), a.html);
writeFileSync(path.join(out, "app.css"), a.css);
console.log(`web app built into ${out}`);
