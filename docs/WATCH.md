# Watch and fix: the director's review and the finish loop (`studio_watch`)

An agent that edits video cannot watch its own result. It reads a plan, starts a render and reports "done", while
the white title sits on a white wall, a cut lands in the middle of a word and three seconds of nothing play before
the next sentence. `studio_check` already measures the file (loudness, black frames, length, platform rules).
`studio_watch` adds what an editor sees and hears when the video plays, and can repair it on its own.

Everything runs on this computer with FFmpeg. Nothing is uploaded and no model is asked for an opinion: every
finding is a measurement with a time, and every fix is a list of ordinary `studio_edit` operations.

## What it measures

| Code | What was measured | Fix it offers |
| --- | --- | --- |
| `TEXT_LOW_CONTRAST` | The text is drawn again exactly as the render draws it (same style, line breaks and font) on a blank frame, so its real box is known. The picture around the letters in up to three frames of the render gives a contrast ratio. Under 1.8:1 for text without its own box is reported. | The first other position where the same frames give 3:1 or more; else the lower-third box behind the text |
| `TEXT_IN_UI_ZONE` | The text's box reaches into the part of a 9:16 frame that TikTok, Reels, Shorts or a Story covers with its own caption and buttons | A position that is clear of the interface, the captions and other texts |
| `TEXT_OVER_CAPTIONS` | A text and the captions are on screen at the same time in the same place | As above |
| `TEXT_OVER_TEXT` | A text and the opening title, end title or label are in the same place at the same time | Another position for the text |
| `TEXT_NOT_SHOWN` | An end title in an edit under 3 seconds: it never appears | None: remove it or make the edit longer |
| `COLOR_JUMP` | The same view on both sides of a hard cut, with another brightness or tint | `studio_color_match` |
| `SAME_VIEW_CUT` | Both sides of a cut show almost the same view: the picture hops | The second shot a little closer (creative) |
| `DIRECTION_CHANGE` | The whole picture moves to one side before the cut and to the other side after it | None: often intended |
| `TEXT_OUT_OF_FRAME` | The letters run to the edge of the picture | The lower-third style when that fits |
| `TEXT_TOO_BRIEF` | Less time on screen than the text needs (about 20 characters per second) | A later end time |
| `CAPTIONS_LOW_CONTRAST`, `CAPTIONS_IN_UI_ZONE`, `CAPTIONS_OUT_OF_FRAME` | The same for captions, on a sample of up to six cues and the longest line; static captions through drawtext, animated ones through libass | `captionStyle:"box"`, another `captionPosition` |
| `DEAD_AIR` | The level of the finished mix in 20 ms steps: 1.5 s or more below −45 dBFS (or 30 dB under the level of the parts that sound), outside the fades | Cut the silence out and keep 0.2 s on each side (`remove_ranges`, in source seconds) |
| `ABRUPT_END` | The sound holds its level through the whole last tenth of a second and there is no fade-out | A 0.4 s fade-out (creative: not applied unless you ask) |
| `CUT_MID_WORD` | With a transcript: a shot starts or ends inside a spoken word | Move the cut to just before or after the word |
| `ENDS_MID_SENTENCE` | With a transcript: the last shot ends before the sentence does | Extend the shot to the end of the sentence, when that is at most 4 s away |
| `NO_SOUND`, `MOSTLY_SILENT` | The render has less than half a second of sound above −60 dBFS, or more than 80 % of it is silent (the `QC_SILENCE` list then keeps the times) | none |

All issues of `studio_check` are in the same answer (review, loudness, true peak, black or frozen picture,
length, platform rules), and the score and grade (AAA to C) count both.

## Watch (read only)

```text
studio_watch {projectId, platform:"tiktok"}
```

It watches the newest render of the current revision (or `exportId`) and answers with `pass`, `score`, `grade`,
`watched` (how many frames, texts and captions were measured and what was skipped) and `issues`. Each issue has
`severity`, `code`, `time` (timeline seconds), `message`, `measured` and, where one exists, `fix` with `label`,
`operations` and `auto`:

- `auto:"safe"`: nothing is removed but measured silence, nothing is reordered and no cut moves except one out of a
  spoken word (or a last shot that lets its sentence finish). The finish loop applies it.
- `auto:"creative"`: it deletes, moves or trims a shot for another reason (black frames), snaps the cuts to the beat,
  adds a fade, or cuts silence that something else depends on (see the limits below). Only with `apply:"all"`.

`offset` and `limit` page the issues (40 per page, at most 100).

## Fix (the closed loop)

```text
studio_watch {projectId, action:"fix", revision, platform:"tiktok"}
studio_wait  {projectId}
studio_watch {projectId, action:"report", image:true}
```

The loop is one job:

1. Render a draft (a preview in the shape of the deliverable) and watch it.
2. Apply the fixes of that pass as **one revision** named `Finish loop pass N: …`. A fix that no longer fits is
   skipped and listed with the reason; it does not stop the others.
3. Render a draft again and watch again. If the score went down or an error appeared, the pass is taken back
   (as a new revision) and the loop stops.
4. Repeat until nothing fixable is left or `maxPasses` (default 3, at most 5) is reached. A fix is never tried twice.
5. Render the final `format` (default: the platform's shape, 1080 wide or high, WhatsApp 1280×720; without a platform
   or for a 16:9 one, the project's `masterFormat`, as `studio_render` makes it; `final:false` skips it), watch it,
   and make a before/after contact sheet: the same moments from the first draft and the last render (followed through
   every cut and trim of every pass, past a brand intro).

`action:"report"` returns `before`, `after`, `passes` (what each pass applied and skipped), `fixed`, `resolved`,
`remaining` (with their fixes, for you to judge), the final `file`, `proof.file` (the JPEG; `image:true` returns it
inline, over MCP as an image) and `undo` (the `studio_restore` call that puts the edit back as it was before the loop).
`status` is `running`, `done`, `failed` or `interrupted` (the Studio restarted while the loop ran); a failed or
interrupted loop also gives `undo` when its passes changed the edit.
`dryRun:true` returns the plan (format, passes, number of renders) and changes nothing.

The loop needs a running Studio 0.14 or later: an older one answers `RESTART_REQUIRED`. Over MCP, `action:"fix"`
waits its turn behind earlier changes like every other change; watching and reporting run side by side.

Options: `apply:"safe"` (default) or `"all"`, `maxPasses`, `format` (any export format), `final`, `platform`.

## From the terminal

```text
node cli.mjs studio watch --project-id <id> --platform tiktok
node cli.mjs studio watch --project-id <id> --action fix --revision 7 --platform tiktok --wait
node cli.mjs studio watch --project-id <id> --action report
```

In the editor: the **Check** tab has **Watch the render**: *Watch the last render* shows the same report with a
*Go to* and a fix button per issue, *Watch and fix* starts the loop and shows the before/after sheet when it is done.

## A real run

A 14-second vertical "talking head" made in code: a white wall, tone bursts as words with a transcript, three
seconds of silence, a white title on the wall, a call to action that is on screen for 0.6 s and reaches into the
TikTok buttons, a cut inside a word and an ending in the middle of a sentence (the end-to-end test in
`test/watch.test.mjs` builds it).

```text
before  C 56    TEXT_LOW_CONTRAST (1.11:1), TEXT_IN_UI_ZONE, TEXT_TOO_BRIEF, CUT_MID_WORD, ENDS_MID_SENTENCE, DEAD_AIR 4.7–7.7 s
pass 1  6 fixes in one revision: title moved to "low", call to action on a lower-third box and up for 2 s,
        the cut moved after "idea", the last shot extended to "most.", 2.58 s of silence cut
after   AAA 96  none of the six left; what remains are tips (sources not analysed, a still picture, no fade at the end)
```

## Limits, said plainly

- Measured signals, not taste. It does not know whether the story works, whether a face is covered or whether a
  joke lands. Look at the before/after sheet and at `studio_storyboard {exportId}`.
- Contrast is measured where the letters are, at up to three moments per text; a background that changes between
  them can be missed. All texts and the fixed `title`, `endTitle` and `label` are measured; of the captions at most 60,
  spread evenly. `watched.coverage` says how much of what is on screen was measured.
- Interface zones are guidance from creator guides for 1080×1920 (TikTok 108 px top, 320 bottom, 60 left, 120 right;
  Reels 220 top, 420 bottom; Shorts and Stories the centred 900×1400 box). Platforms do not enforce them and move
  their buttons. They are only applied to 9:16 renders.
- Cuts in words and sentence endings need a transcript (`studio_transcribe` or an imported one) with punctuation.
- A cut for dead air moves the picture that follows. Texts, markers, effects and layers keep their timeline
  times, so when one of them lies after the silence the cut is marked creative and left to you. A voice-over
  (`narration`) runs on the timeline to the end of the edit, so with a voice-over every dead-air cut is creative.
  The cut removes the source range from every shot that plays it: when another shot plays the same footage, the cut
  is creative too.
- Sound that is clipped cannot occur in a render (the master limiter holds it at −1.5 dBFS); distortion that is
  already in a recording is a matter for `studio_audio_repair`.
- Each pass is a render. On a long edit use `maxPasses:1` first, or `final:false` and render the formats yourself.
