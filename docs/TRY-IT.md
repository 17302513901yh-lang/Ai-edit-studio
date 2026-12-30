# Try the studio without your own footage

No clips at hand? FFmpeg can make them. This page goes from an empty folder to
a finished video: three short test clips, a first edit from the command line and
one change in the editor. Nothing to search for or download except the studio.

You need Git, Node 20 or newer and FFmpeg. Every command is one line and works as
written in PowerShell on Windows and in the terminal on macOS and Linux. On
Windows, use PowerShell: the folder paths below do not work in Command Prompt or
Git Bash.

## Get the studio

Open a terminal in an empty folder and stay in that folder for the whole page.

```sh
git clone https://github.com/laaielichter/ai-edit-studio.git
node ai-edit-studio/cli.mjs doctor
```

`"ok": true` at the top means Node and FFmpeg are ready.

## Make three clips

**Movement**, 8 seconds without sound: a zoom into a fractal, so there is always
something moving.

```sh
ffmpeg -f lavfi -i "mandelbrot=size=1280x720:rate=30:end_scale=0.01" -t 8 -pix_fmt yuv420p moving.mp4
```

**A voice-like tone**, 8 seconds: a low hum that pulses like syllables and stops
for a breath every 3 seconds, over a slow colour gradient. It has the rhythm of
speech but no words, so it will not give you captions.

```sh
ffmpeg -f lavfi -i "gradients=size=1280x720:rate=30:c0=navy:c1=orange:nb_colors=2:seed=7:speed=0.02" -f lavfi -i "sine=frequency=160:sample_rate=48000,vibrato=f=5:d=0.4,tremolo=f=4:d=0.9,volume=0:enable='gte(mod(t,3),2.2)'" -t 8 -pix_fmt yuv420p voice.mp4
```

**A still**, 4 seconds without sound: colour bars that do not move.

```sh
ffmpeg -f lavfi -i "smptehdbars=size=1280x720:rate=30" -t 4 -pix_fmt yuv420p still.mp4
```

FFmpeg prints a lot of text while it works. That is normal.

You now have `moving.mp4`, `voice.mp4` and `still.mp4`. If a file already exists,
FFmpeg asks before it replaces it.

## Edit from the command line

Create a project with the three clips. The studio needs full paths, and `$PWD`
fills in the folder you are in.

```sh
node ai-edit-studio/cli.mjs studio create --name "Try it" --inputs "$PWD/moving.mp4,$PWD/voice.mp4,$PWD/still.mp4"
```

Copy the `id` under `project` from the answer. It looks like
`1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed`. In the next command, replace `PROJECT_ID`
with your own id before you press Enter. Director mode then makes and renders the edit:

```sh
node ai-edit-studio/cli.mjs studio auto_edit --project-id PROJECT_ID --platform youtube --title "My first edit" --render true --wait
```

If the answer says `invalid identifier`, `PROJECT_ID` is still in the command.

The render can take a minute or more. When it is done, `output` near the end of the
answer is the path of your MP4. Open it: the title appears over the first shot, and
the fractal and the gradient follow each other.

The colour bars are missing, and that is correct. Director mode leaves out
stretches where nothing moves and nothing is heard. You put them back in the next
step.

## Change it in the editor

The commands above already started the studio in the background.

1. Open <http://127.0.0.1:32146> and click **Try it** under **Recent projects**.
2. Under **Sources**, click `still.mp4`. It says `0% used`. No Sources list on the
   left? Make the window wider, or scroll to the bottom of the page.
3. Click **Append**. The colour bars are now the last shot on the timeline, and
   `still.mp4` says `100% used`.
4. Click **Export ↗**. This saves the edit and renders a widescreen, a vertical and
   a WhatsApp version.

The bar at the bottom shows the progress. The finished videos are listed under
**Exports** in the **Export** tab.

## Next

- Swap in your own clips: the same commands work with any MP4 or MOV.
- Build a video from one text file: [story documents](STORY.md).
- Look up a word you do not know: [glossary](GLOSSARY.md).
