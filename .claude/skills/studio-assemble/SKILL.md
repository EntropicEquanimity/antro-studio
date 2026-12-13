---
name: studio-assemble
description: Assemble and preview an antro-studio video (stages 6 and 7) from the person's recordings. Use when a project is at the assemble or preview stage.
---

# Assemble and preview (stages 6–7)

Follow the person's standing rules in `docs/EDITING-RULES.md` (music by mood and swapped at topic changes, bed level, one voice, units on numbers, shot mix) and, for visuals, `docs/CONTENT-RULES.md` (real footage and screen recordings first; animation only for the character and charts). Open and close the video with the brand's signature intro and ending from `brands/<brand>/BRAND.md`.

Start only after the person has recorded: `project_status` should list `media/raw/voice.*` and at least one `media/raw/capture-*`. If either is missing, stop and tell the person what is missing.

1. **Transcribe** with `transcribe`. The first run downloads whisper.cpp and its model, which takes a while. Compare the transcript with the script's `VO:` lines. If the person changed wording on purpose, keep their wording.
2. **Assemble** with `assemble`. Defaults come from script.md (the hook becomes the title text, plus the style). Music is the least used publishable track matching the style's moods. Pass `music` to choose one (`lib_search` with `kind: music`, `publishable: true`), or `noMusic` if nothing fits.
3. `project_advance` (assemble → preview).
4. **Preview** with `render` and `quality: preview`. When the hard checks pass, the Preview stage finishes on its own.
   - If checks fail, read the messages. Typical fixes: too long → cut beats in `timeline.json` (`timeline_get`, `timeline_put`) or send the project back to script; black frames → more capture footage is needed (ask the person); licences → pick another asset.
5. The project is now at **review**. Follow `studio-review`: a fresh judge agent scores the preview. If it sends the project back here, the fixes are in `notes`. Apply every priority 1 fix, then repeat steps 3–5.

Don't render `final` before the person approves the review.
