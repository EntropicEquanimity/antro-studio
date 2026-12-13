# Brand kits

Each channel the studio makes videos for has one folder here, named by its brand ID: an acronym of the channel's name (`EMG` for EntropyMakethGameth, `BLS` for Baseline Sense). Always refer to a channel by its name or acronym, never by a letter.

Each folder holds the channel's identity: what makes its videos recognisably its own. New channels start from `_template/`.

```
brands/
  README.md          this file
  _template/         copy this folder to start a new brand
    BRAND.md
  EMG/               EntropyMakethGameth
  BLS/               Baseline Sense
    BRAND.md         the identity
    assets/          mascot files, intro template, logo (large media git-ignored)
```

## What goes where

| File | Holds |
|---|---|
| `niche/<id>.yaml` (set with `niche_set`) | What the channel is about: niche, audience, tone, topics |
| `brands/<id>/BRAND.md` | How it looks and sounds: mascot, look, signature intro and outro, on-screen text style, voice, music moods, thumbnails |
| `docs/CONTENT-RULES.md` | Writing and research rules that every topic channel shares |
| `docs/EDITING-RULES.md` | Editing and mix rules that every channel shares |

A brand kit only records where the channel differs from the shared rules, or which option it picked. It never repeats a shared rule.

## How agents use it

Before writing a brief or script, assembling, or packaging a project, read `brands/<brand>/BRAND.md` for that project's brand. Every video of the brand uses its signature pieces (the intro, outro and tag) unless the person says otherwise for that project. When the person approves a new identity decision, record it in the brand's `BRAND.md` the same day.
