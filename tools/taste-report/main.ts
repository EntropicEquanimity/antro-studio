import { buildReport, loadTasteData, renderMarkdown } from "./report.js";

/** Read-only: prints to stdout, writes no file. */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const home = arg("--home") ?? process.env.STUDIO_HOME ?? process.cwd();
const window = arg("--window") ? Number(arg("--window")) : 10;
if (!Number.isFinite(window) || window < 1) {
  console.error("--window must be a positive number");
  process.exit(2);
}

const data = await loadTasteData(home);
const report = buildReport(data, { window });
console.log(process.argv.includes("--json") ? JSON.stringify(report, null, 2) : renderMarkdown(report));
