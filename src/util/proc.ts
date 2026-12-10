import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/** promisify(execFile) that never flashes a console window on Windows (the installed studio runs without one). */
export const runHidden: typeof execFileP = ((file: string, args?: readonly string[], opts?: object) =>
  (execFileP as any)(file, args ?? [], { windowsHide: true, ...(opts ?? {}) })) as typeof execFileP;
