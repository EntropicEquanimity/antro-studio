import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { once } from "node:events";

export class UploadError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Save an uploaded body into `dir` under a safe, unused file name; returns the file's path. */
export async function saveUpload(req: AsyncIterable<Buffer | Uint8Array>, dir: string, rawName: string, maxBytes: number): Promise<string> {
  const clean = path.basename(rawName.split("\\").join("/")).replace(/[^A-Za-z0-9._ -]/g, "_").trim().replace(/^\.+/, "");
  if (!clean) throw new UploadError(400, "missing file name");
  await fs.mkdir(dir, { recursive: true });
  const ext = path.extname(clean);
  const stem = path.basename(clean, ext);
  let file = path.join(dir, clean);
  for (let i = 2; ; i++) {
    try {
      await fs.writeFile(file, "", { flag: "wx" });
      break;
    } catch (e: any) {
      if (e.code !== "EEXIST" || i > 999) throw new UploadError(500, "could not create the file");
      file = path.join(dir, `${stem} (${i})${ext}`);
    }
  }
  const out = createWriteStream(file);
  let bytes = 0;
  try {
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new UploadError(413, "file too large");
      if (!out.write(chunk)) await once(out, "drain");
    }
    out.end();
    await once(out, "finish");
  } catch (e) {
    out.destroy();
    await fs.rm(file, { force: true });
    throw e;
  }
  if (bytes === 0) {
    await fs.rm(file, { force: true });
    throw new UploadError(400, "empty file");
  }
  return file;
}
