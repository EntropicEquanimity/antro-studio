"""Analyze a short video (reel/short/tiktok): download, transcript, cuts, frames, summary.

Usage: reel_analyze.py <url-or-file> [--out DIR] [--model small] [--device cpu]
                       [--threshold 27] [--keep-going] [--yt-dlp PATH]
"""
import argparse
import csv
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEFAULT_YTDLP = r"C:\Users\joshu\Desktop\yt-dlp.exe"
T0 = time.time()
timings = {}


def log(msg):
    print(f"[{time.time() - T0:6.1f}s] {msg}", flush=True)


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", **kw)


def tc(sec):
    """Seconds -> mm:ss.s"""
    m, s = divmod(max(sec, 0), 60)
    return f"{int(m):02d}:{s:04.1f}"


def timed(name, fn, keep_going):
    log(f"{name} ...")
    t = time.time()
    try:
        result = fn()
    except Exception as e:
        if not keep_going:
            raise
        log(f"{name} FAILED ({e}); continuing (--keep-going)")
        result = None
    timings[name] = round(time.time() - t, 1)
    log(f"{name} done in {timings[name]}s")
    return result


# ---- step 1/2: id and download -------------------------------------------------

def is_url(s):
    return re.match(r"^https?://", s, re.I) is not None


def get_id(src, ytdlp):
    if not is_url(src):
        return re.sub(r"[^\w.-]+", "_", Path(src).stem)
    r = run([ytdlp, "--print", "id", "--skip-download", "--no-playlist", src])
    vid = r.stdout.strip().splitlines()[-1].strip() if r.returncode == 0 and r.stdout.strip() else ""
    if not vid:
        last = [p for p in src.split("?")[0].split("/") if p][-1]
        vid = last
    return re.sub(r"[^\w.-]+", "_", vid)


def fetch_video(src, folder, ytdlp):
    if not is_url(src):
        p = Path(src)
        if not p.is_file():
            sys.exit(f"File not found: {src}")
        dest = folder / f"video{p.suffix}"
        shutil.copy2(p, dest)
        return dest
    cmd = [ytdlp, "-f", "bv*+ba/b", "--merge-output-format", "mp4", "-o", str(folder / "video.%(ext)s"),
           "--no-playlist", "--write-info-json", src]
    r = run(cmd)
    if r.returncode != 0:
        tail = "\n".join(r.stderr.strip().splitlines()[-8:])
        print(tail, file=sys.stderr)
        hint = ""
        low = r.stderr.lower()
        if any(w in low for w in ("login", "cookies", "rate-limit", "rate limit", "sign in")):
            hint = " It looks like the site wants a login, cookies or is rate-limiting; no cookies are ever passed."
        print(f"yt-dlp failed (exit {r.returncode}).{hint}", file=sys.stderr)
        sys.exit(2)
    info = folder / "video.info.json"
    if info.exists():
        info.replace(folder / "source.info.json")
    vids = [f for f in folder.glob("video.*") if f.suffix.lower() not in (".json", ".part")]
    if not vids:
        print("yt-dlp finished but no video file was found.", file=sys.stderr)
        sys.exit(2)
    return vids[0]


# ---- step 3: probe -----------------------------------------------------------------

def probe(video):
    r = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(video)])
    data = json.loads(r.stdout or "{}")
    streams = data.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video"), {})
    num, _, den = (v.get("avg_frame_rate") or v.get("r_frame_rate") or "0/1").partition("/")
    fps = float(num) / float(den or 1) if float(den or 1) else 0.0
    dur = float(data.get("format", {}).get("duration") or v.get("duration") or 0)
    return {"duration": dur, "width": v.get("width", 0), "height": v.get("height", 0),
            "fps": round(fps, 2), "has_audio": any(s.get("codec_type") == "audio" for s in streams)}


# ---- step 4: transcript -------------------------------------------------------------

def transcribe(video, folder, model, device):
    from faster_whisper import WhisperModel
    m = WhisperModel(model, device=device, compute_type="int8",
                     download_root=str(REPO / ".tools" / "whisper-models"))
    # Decode with ffmpeg rather than letting faster-whisper use PyAV: faster-whisper 1.2.1
    # passes an argument PyAV 19 removed. 16 kHz mono float32, which is what Whisper takes.
    import numpy as np
    pcm = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(video), "-vn", "-ac", "1",
                          "-ar", "16000", "-f", "s16le", "-"], capture_output=True, check=True).stdout
    audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
    segs, info = m.transcribe(audio, word_timestamps=False, vad_filter=True)
    segments = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segs]
    (folder / "transcript.txt").write_text(
        "\n".join(f"[{tc(s['start'])} - {tc(s['end'])}] {s['text']}" for s in segments) + "\n", encoding="utf-8")
    (folder / "transcript.json").write_text(json.dumps(
        {"language": info.language, "language_probability": round(info.language_probability, 3),
         "segments": segments}, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"language": info.language, "segments": segments}


# ---- step 5: scenes -----------------------------------------------------------------

def detect_shots(video, folder, threshold, duration):
    from scenedetect import open_video, SceneManager, ContentDetector
    vid = open_video(str(video))
    sm = SceneManager()
    sm.add_detector(ContentDetector(threshold=threshold))
    sm.detect_scenes(vid)
    shots = [(a.seconds, b.seconds) for a, b in sm.get_scene_list()]
    if not shots:
        shots = [(0.0, duration)]
    with open(folder / "cuts.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["shot", "start_s", "end_s", "length_s", "start_tc", "end_tc"])
        for i, (a, b) in enumerate(shots, 1):
            w.writerow([i, f"{a:.2f}", f"{b:.2f}", f"{b - a:.2f}", tc(a), tc(b)])
    (folder / "cuts.txt").write_text("\n".join(
        f"shot {i:03d}  {tc(a)} - {tc(b)}  ({b - a:.1f}s)" for i, (a, b) in enumerate(shots, 1)) + "\n",
        encoding="utf-8")
    return shots


# ---- step 6: frames -----------------------------------------------------------------

def extract_frames(video, folder, shots, height):
    out = folder / "frames"
    out.mkdir(exist_ok=True)
    names = []
    for i, (a, b) in enumerate(shots, 1):
        mid = (a + b) / 2
        name = f"shot_{i:03d}_{mid:.1f}s.jpg"
        cmd = ["ffmpeg", "-y", "-v", "error", "-ss", f"{mid:.3f}", "-i", str(video), "-frames:v", "1", "-q:v", "3"]
        if height > 720:
            cmd += ["-vf", "scale=-2:720"]
        run(cmd + [str(out / name)])
        names.append(name)
    return names


# ---- step 7: summary ----------------------------------------------------------------

def write_summary(folder, src, meta, tr, shots, timings_):
    info = {}
    ip = folder / "source.info.json"
    if ip.exists():
        info = json.loads(ip.read_text(encoding="utf-8"))
    lens = [b - a for a, b in shots] if shots else []
    words = sum(len(s["text"].split()) for s in tr["segments"]) if tr else None
    wpm = round(words / (meta["duration"] / 60), 1) if tr and meta["duration"] else None
    files = sorted(str(p.relative_to(folder)).replace("\\", "/") for p in folder.iterdir() if p.is_file())
    if (folder / "frames").is_dir():
        files.append("frames/ (one jpg per shot)")
    d = {
        "source": src, "title": info.get("title"), "uploader": info.get("uploader"),
        "upload_date": info.get("upload_date"), "duration_s": round(meta["duration"], 2),
        "resolution": f"{meta['width']}x{meta['height']}", "fps": meta["fps"],
        "language": tr["language"] if tr else None,
        "cuts": max(len(shots) - 1, 0), "shots": len(shots),
        "shot_avg_s": round(statistics.mean(lens), 2) if lens else None,
        "shot_median_s": round(statistics.median(lens), 2) if lens else None,
        "shot_shortest_s": round(min(lens), 2) if lens else None,
        "shot_longest_s": round(max(lens), 2) if lens else None,
        "words": words, "words_per_minute": wpm,
        "audio": "yes" if meta["has_audio"] else "none (no audio stream, transcript skipped)",
        "timings_s": timings_, "files": files,
    }
    (folder / "summary.json").write_text(json.dumps(d, indent=2, ensure_ascii=False), encoding="utf-8")
    lines = [f"# Reel analysis: {d['title'] or folder.name}", "",
             f"- Source: {src}",
             f"- Uploader: {d['uploader'] or 'n/a'}   Uploaded: {d['upload_date'] or 'n/a'}",
             f"- Duration: {d['duration_s']}s   Resolution: {d['resolution']}   FPS: {d['fps']}",
             f"- Audio: {d['audio']}",
             f"- Language: {d['language'] or 'n/a'}   Words: {words if words is not None else 'n/a'}"
             f"   Words/min: {wpm if wpm is not None else 'n/a'}",
             f"- Shots: {d['shots']}   Cuts: {d['cuts']}",
             f"- Shot length (s): avg {d['shot_avg_s']}, median {d['shot_median_s']}, "
             f"shortest {d['shot_shortest_s']}, longest {d['shot_longest_s']}",
             f"- Timing (s): " + ", ".join(f"{k} {v}" for k, v in timings_.items()), "",
             "## Files"] + [f"- {f}" for f in files]
    (folder / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="Analyze a reel: transcript, cuts, frames, summary.")
    ap.add_argument("source", help="URL or local video file")
    ap.add_argument("--out", default=str(REPO / "reels"))
    ap.add_argument("--model", default="small")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--threshold", type=float, default=27)
    ap.add_argument("--keep-going", action="store_true", help="continue if transcript/scenes/frames fail")
    ap.add_argument("--yt-dlp", default=os.environ.get("REEL_YTDLP", DEFAULT_YTDLP))
    a = ap.parse_args()

    log("id")
    folder = Path(a.out) / get_id(a.source, a.yt_dlp)
    folder.mkdir(parents=True, exist_ok=True)

    video = timed("download", lambda: fetch_video(a.source, folder, a.yt_dlp), False)
    meta = timed("probe", lambda: probe(video), False)
    tr = None
    if meta["has_audio"]:
        tr = timed("transcript", lambda: transcribe(video, folder, a.model, a.device), a.keep_going)
    else:
        log("no audio stream; skipping transcript")
    shots = timed("scenes", lambda: detect_shots(video, folder, a.threshold, meta["duration"]), a.keep_going) or []
    if shots:
        timed("frames", lambda: extract_frames(video, folder, shots, meta["height"]), a.keep_going)
    timings["total"] = round(time.time() - T0, 1)
    write_summary(folder, a.source, meta, tr, shots, dict(timings))
    log(f"done. Output: {folder}")


if __name__ == "__main__":
    main()
