# Screen recordings for videos

How Claude records b-roll of websites (listing sites, job boards, calculators, posts) for the person's videos. Clips go in the project's `media/raw/screen/`, with a `CLIPS.md` that lists what each clip shows and what to blur or cut.

## Setup

1. Open a new tab with Claude in Chrome (`tabs_context_mcp` with `createIfEmpty`). It opens in its own window, which keeps the person's other tabs out of frame.
2. Find that window's handle with a PowerShell `EnumWindows` call, matching on the page title. Move it onto the second monitor (`\\.\DISPLAY1`, x −1920 to 0) and press F11 there (SetForegroundWindow, then a keybd_event for F11). Fullscreen hides the tab strip, bookmarks bar and taskbar.
3. Grab one test frame and look at it before recording:

   ```
   ffmpeg -f gdigrab -offset_x -1920 -offset_y 0 -video_size 1920x1080 -draw_mouse 0 -i desktop -frames:v 1 test.png
   ```

   Save it to the scratchpad, never the project.

## Recording

- **Command.** Run one clip per action sequence, in the background, with a fixed length (`-t`). Write to `.mkv` so a stopped clip still plays.

  ```
  ffmpeg -f gdigrab -framerate 30 -offset_x -1920 -offset_y 0 -video_size 1920x1080 -draw_mouse 0 -i desktop -t 60 -vf "crop=1731:974:94:104,scale=1920:1080" -c:v libx264 -preset ultrafast -crf 16 -pix_fmt yuv420p NN_name_raw.mkv
  ```

  The crop removes the top 104 px. Claude in Chrome's "debugging this browser" bar and "Claude is working here" badge sit there, and the page can't hide them.
- **Pacing.** Drive the page with `browser_batch` and leave 2–4 s waits between actions, so the viewer can read. Type in short chunks.
- **Afterwards.** Make a contact sheet of every clip (`fps=8/duration,tile=4x2`) and look at it before keeping the clip. Then convert to `.mp4` and delete the raw `.mkv`.

## Traps

- **Chrome's Google sign-in prompt (FedCM).** On sites with "Sign in with Google" it shows the person's email addresses in a dark box at the top right. Page scripts can't remove it.
  - Close it before recording with a real click on its X.
  - Check every clip for it.
  - If it got recorded, paint that corner over in the final file and delete the raw recording.
- **Sites where the person is signed in (X, for example).** These show their account name and local trends. Crop the recording to the content column (for X: `crop=640:976:560:104`).
- **Sign-in walls.** Indeed asked for a sign-in on a second search. Never sign in or create an account to get past one. A direct search URL sometimes works; otherwise list the shot for the person.
- **Bot checks.** Don't attempt CAPTCHAs or "press and hold" checks. Stop and tell the person.
- **Leftovers at the end of a clip.** A clip can run into the next page load. Trim it to the last frame of its own page.
- **Before finishing.** Press F11 again to leave fullscreen, and close the tab.
