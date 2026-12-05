"""Voice engine bake-off (dev tool, not shipped). Compares VoxCPM2, Qwen3-TTS and Chatterbox
on the same reference clip and sentences: speed, peak VRAM, speaker similarity, plus WAVs to listen to.

Usage (in a fresh venv with torch + the engines you want to test):
  python bakeoff.py --ref my_voice.wav --ref-text "what I say in the clip" --out out [--device cuda|cpu] [--engines voxcpm,qwen,chatterbox]
Engine API calls were written from the model cards and are UNTESTED; each engine is isolated so one failing does not stop the rest.
Output: out/<engine>/<lang>-<n>.wav and out/report.md
"""
import argparse, json, time, traceback
from pathlib import Path
import numpy as np, soundfile as sf, torch

def load_voxcpm(device):
    from voxcpm import VoxCPM
    m = VoxCPM.from_pretrained("openbmb/VoxCPM2")
    sr = m.tts_model.sample_rate
    def gen(text, lang, ref, ref_text):
        return np.asarray(m.generate(text=text, prompt_wav_path=ref, prompt_text=ref_text)), sr
    return gen

def load_qwen(device):
    from qwen_tts import Qwen3TTSModel
    m = Qwen3TTSModel.from_pretrained("Qwen/Qwen3-TTS-12Hz-1.7B-Base", device_map=device, dtype=torch.bfloat16 if device == "cuda" else torch.float32)
    names = {"en": "English", "zh-TW": "Chinese", "es": "Spanish"}
    def gen(text, lang, ref, ref_text):
        wavs, sr = m.generate_voice_clone(text=text, language=names[lang], ref_audio=ref, ref_text=ref_text)
        return np.asarray(wavs[0]), sr
    return gen

def load_chatterbox(device):
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    m = ChatterboxMultilingualTTS.from_pretrained(device=device)
    ids = {"en": "en", "zh-TW": "zh", "es": "es"}
    def gen(text, lang, ref, ref_text):
        return m.generate(text, language_id=ids[lang], audio_prompt_path=ref).squeeze().cpu().numpy(), m.sr
    return gen

ENGINES = {"voxcpm": load_voxcpm, "qwen": load_qwen, "chatterbox": load_chatterbox}

def similarity_fn(device):
    import torchaudio
    from speechbrain.inference.speaker import EncoderClassifier
    enc = EncoderClassifier.from_hparams("speechbrain/spkrec-ecapa-voxceleb", run_opts={"device": device})
    def emb(path):
        wav, sr = torchaudio.load(str(path))
        wav = torchaudio.functional.resample(wav.mean(0, keepdim=True), sr, 16000)
        return enc.encode_batch(wav).squeeze()
    def sim(a, b):
        return float(torch.nn.functional.cosine_similarity(emb(a), emb(b), dim=0))
    return sim

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--ref", required=True); p.add_argument("--ref-text", required=True)
    p.add_argument("--out", default="out"); p.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    p.add_argument("--engines", default="voxcpm,qwen,chatterbox")
    a = p.parse_args()
    sents = json.loads((Path(__file__).parent / "sentences.json").read_text(encoding="utf-8"))
    out = Path(a.out); out.mkdir(exist_ok=True)
    sim = similarity_fn(a.device)
    rows = []
    for name in a.engines.split(","):
        try:
            if a.device == "cuda": torch.cuda.reset_peak_memory_stats()
            t0 = time.time(); gen = ENGINES[name](a.device); load_s = time.time() - t0
            for lang, lines in sents.items():
                for i, text in enumerate(lines):
                    t0 = time.time(); wav, sr = gen(text, lang, a.ref, a.ref_text); took = time.time() - t0
                    f = out / name / f"{lang}-{i}.wav"; f.parent.mkdir(exist_ok=True, parents=True)
                    sf.write(f, wav, sr)
                    dur = len(wav) / sr
                    vram = torch.cuda.max_memory_allocated() / 2**30 if a.device == "cuda" else 0
                    rows.append((name, lang, i, round(load_s, 1), round(took / dur, 2), round(vram, 1), round(sim(a.ref, f), 3), "ok"))
        except Exception as e:
            traceback.print_exc(); rows.append((name, "-", 0, 0, 0, 0, 0, f"FAILED: {e}"))
        finally:
            torch.cuda.empty_cache() if a.device == "cuda" else None
    md = ["| engine | lang | line | load s | gen time / audio time | peak VRAM GB | similarity to ref | status |", "|---|---|---|---|---|---|---|---|"]
    md += ["| " + " | ".join(map(str, r)) + " |" for r in rows]
    (out / "report.md").write_text("\n".join(md) + "\n\nListen to the WAVs too; similarity is only a rough guide. Check zh-TW output uses Traditional wording/pronunciation.\n", encoding="utf-8")
    print("\n".join(md))

if __name__ == "__main__":
    main()
