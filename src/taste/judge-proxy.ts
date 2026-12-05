import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The Antigravity CLI asks for permission to run a command when a video has no audio stream, and a
 * headless run can't answer, so it returns nothing. Give such a video a silent track in a copy.
 * Returns the file to show the judge: the original when it already has audio.
 */
export async function videoForJudge(video: string, outDir: string, ffmpeg = "ffmpeg", ffprobe = "ffprobe"): Promise<string> {
  try {
    const { stdout } = await run(ffprobe, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", video], { windowsHide: true });
    if (stdout.trim()) return video;
  } catch {
    return video; // can't probe it: let the judge try the original
  }
  const out = path.join(outDir, "judge-with-audio.mp4");
  await run(ffmpeg, ["-y", "-loglevel", "error", "-i", video, "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-shortest", "-c:v", "copy", "-c:a", "aac", out], { windowsHide: true });
  return out;
}
