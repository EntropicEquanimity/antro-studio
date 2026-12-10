# VoiceStudio narrators

VoiceStudio is a speech server that runs on this PC (http://127.0.0.1:3900). The studio uses it to speak script lines in a narrator's voice, so you can skip recording a line yourself or mix voices.

## Start it

On the voiceover page, press **Start VoiceStudio** in the Narrator panel. It starts the server in the background (output goes to `runtime/voicestudio.log`) and the panel checks every few seconds until it is running; the first start takes about a minute. **Stop VoiceStudio** ends it again (only the process listening on VoiceStudio's port, and the one the studio started).

Fallback: open PowerShell and run `tools\voicestudio-start.ps1` (it expects VoiceStudio in `D:\VoiceStudio`; change `voiceStudio.dir` in studio.local.yaml and pass `-Dir` if it lives elsewhere). Leave the window open. The Narrator panel says whether it is running.

## Licence

Use the engine `voxcpm2` (Apache-2.0). Do not switch VoiceStudio to its default OmniVoice engine: its weights are non-commercial, so videos made with it could not be published safely.

## Cloning consent

Only make a narrator from your own voice, or from a voice whose owner gave you permission. The page asks you to tick "This is my own voice, or I have permission to use it", and the command line needs `--i-have-permission`. Agents cannot make narrators.

## How narrators work

- Record one line yourself first. "Use my voice as a narrator" (or `studio narrator clone <project> --name Me --line 1 --i-have-permission`) copies your picked take of that line, and the words you said, into VoiceStudio as a voice. The list is kept in `library/narrators/narrators.json` (names only, no audio).
- Pick a narrator on the voiceover page, then "Generate this line" or "Generate all lines". On the command line: `studio voice synthesize <project> --narrator <id> [--lines 1,2]`. Agents use the `narrator_list` and `voice_synthesize` tools.
- Each generated line becomes that line's newest, picked take, trimmed like a recording. It takes about 5 seconds a line. Lines that fail are listed, and finished ones are kept.
- To switch narrators line by line, generate again for just the lines you want with another narrator (`--lines 3 --narrator other`). The old takes stay in the take list, so you can pick any of them back. "Use these takes" joins the picked take of each line as usual.
- `studio narrator list|clone|remove|default` manage narrators. The default is used when none is named.
