# Voice engine bake-off (dev tool)
Decides the default "clone my voice" engine (see project plan). Not shipped to end users.

1. Make a venv: `python -m venv .venv` then install `torch torchaudio soundfile speechbrain` plus the engines to test: `voxcpm`, `qwen-tts`, `chatterbox-tts` (use separate venvs if their dependencies clash and pass `--engines`).
2. Record a 10-30 s clean clip of your voice (wav) and note exactly what you say.
3. `python bakeoff.py --ref clip.wav --ref-text "..." --out out`
4. Compare `out/report.md` (speed, VRAM, similarity) and listen to the WAVs, especially zh-TW and es. Run once with `--device cpu` to measure CPU speed.

Engine calls are written from model cards and untested; fix any API mismatch first. Weights are downloaded by the libraries to the Hugging Face cache (check each model's licence before shipping: VoxCPM2 and Qwen3-TTS Apache-2.0, Chatterbox MIT).
