// usage: node qwen.mjs promptFile outFile [contextFiles...]
import fs from "node:fs";
const [, , pf, out, ...ctx] = process.argv;
let prompt = "";
for (const f of ctx) prompt += `\n=== FILE ${f} ===\n${fs.readFileSync(f, "utf8")}\n`;
prompt += "\n=== TASK ===\n" + fs.readFileSync(pf, "utf8") + "\nReply with ONLY the complete file contents, no markdown fences, no commentary.";
const r = await fetch("http://localhost:11434/api/generate", { method: "POST", body: JSON.stringify({ model: "qwen2.5-coder:14b", prompt, stream: true, options: { num_ctx: 16384, temperature: 0.2 } }) });
let t = "";
const dec = new TextDecoder(); let buf = "";
for await (const c of r.body) { buf += dec.decode(c, { stream: true }); let i; while ((i = buf.indexOf(String.fromCharCode(10))) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) t += JSON.parse(l).response ?? ""; } }
t = t.trim();
t = t.replace(/^```\w*\n/, "").replace(/\n```$/, "");
fs.writeFileSync(out, t + "\n");
console.log("wrote", out, t.length);
