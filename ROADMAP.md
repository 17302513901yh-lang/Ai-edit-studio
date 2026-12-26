# Roadmap

What exists, what is partly there and what is next. It is written so that the next person or agent can start without
asking. Why these priorities: [COMPETITION.md](COMPETITION.md). Measurements: [BENCHMARKS.md](BENCHMARKS.md).

**✅ works and is tested · 🟡 works, with the gap named · ❌ not built.** ★ = new in 0.15 or 0.16

## Next, in this order

1. **Measure on Windows with an NVIDIA card**: `node tools/benchmark.mjs --out rtx5080.json`, then decide where
   hardware decoding pays off. Needs that PC.
2. **Learn from choices, locally.** Keep which version, shot or fix the user kept or rejected, show it, and let it be
   changed or deleted. The reasons of 0.16 (`project.reasons`) and merges are the raw material. Off by default.
3. **Echo removal.** FFmpeg has no good filter for it. A small local model could do it as an optional install; check
   licence and quality on real rooms first.
4. **Search the picture.** Needs a local vision model as an optional install, like whisper.cpp now. Check licence,
   size and speed on a normal PC first. Without it, no claim of "understanding" the picture.
5. **Nested timelines and free keyframes.** Large: it touches the edit model, the renderer, the history and every tool.
   Write the model down first.

Open issues for contributors are on [GitHub](https://github.com/laaielichter/Ai-edit-studio/issues). Do not take an
issue that somebody claimed.

## Product features

| # | Feature | Status | What there is, and the gap |
| --- | --- | --- | --- |
| 1 | AI director | 🟡 | `studio_auto_edit` per platform. Works on motion, sound and words, not on audience or story |
| 2 | Semantic video search | 🟡 | `studio_search`: speech, labels, markers, loud and busy moments. No objects or people |
| 3 | Narrative | 🟡 | Hook, sections, ends mid-sentence. No detection of missing context |
| 4 | Cinematic editing | 🟡 | Shot choice, rhythm, zooms. No composition or eyeline |
| 5 | Several versions | ✅★ | Other order, pace or opening, only when they differ; one table of measurements; merge to take one over |
| 6 | Continuity | 🟡 | Jump cuts and colour matching. No breaks in movement direction |
| 7 | Subject tracking | ✅★ | `studio_track_subject`: area or crop follows. 🟡 no masks in shape, no correcting of single keyframes |
| 8 | Reframing | ✅★ | Follows motion or the subject you point at; face cam, map or score on top (`insets`). 🟡 you point at the HUD, it is not found by itself |
| 9 | B-roll | 🟡 | By file name and calm stretches. Not by picture |
| 10 | Colour | 🟡 | Matching, LUTs, white balance. No scopes, no skin tones |
| 11 | Sound repair | 🟡 | Noise, hum, clicks, clipping, levels. No echo removal |
| 12 | Sound design | 🟡 | Local effects on cuts, titles and zooms. Not on what happens in the picture |
| 13 | Game trailers | 🟡 | Recipe, template, story documents. No recognition of game events |
| 14 | Long to shorts | ✅ | `studio_find_clips`, sentence-aligned |
| 15 | Multicam | 🟡 | Sync by sound, picture follows the speaker. No reaction shots |
| 16 | Motion graphics | ✅ | Story scenes, titles, callouts, templates with variables |
| 17 | Render inspection | ✅★ | `studio_watch`: every text, the fixed titles, up to 60 captions, with the coverage |
| 18 | Repair | ✅ | `studio_watch {action:"fix"}`, takes back what makes it worse |
| 19 | Editing memory | ❌ | Named styles only. Nothing is learned from rejected edits |
| 20 | Versions | ✅★ | Revisions, diff, restore, copies, merge. 🟡 no visual diff in one step |
| 21 | Timeline | 🟡★ | Frame exact, ripple, snapping, protection, stop and resume. No nesting, no free keyframes |
| 22 | Proxies | 🟡 | `studio_proxies`, on request. Not automatic, 8K not tested |
| 23 | Hardware | 🟡 | NVENC with fallback to the processor. AMD, Intel and hardware decoding not used |
| 24 | Exchange | ✅★ | OTIO, FCPXML, XML and EDL in; OTIO, FCPXML, EDL, CSV, SRT and VTT out. Round trips tested; not opened in the real editors |
| 25 | One click | ✅ | `studio_auto_edit`, or a recipe |

## Agent tools

A new tool costs every agent context, so a wish is first added to an existing tool. The complete list must stay under
90,000 bytes (`test/pro.test.mjs`); 0.16 is at about 89,900, so **the next tool needs shorter descriptions elsewhere**.

| Wish | Where it is |
| --- | --- |
| understand_video, detect_events | 🟡 `studio_analyze`, `studio_highlights` |
| semantic_search | 🟡 `studio_search` |
| analyze_story | 🟡 `studio_review` |
| plan_storyboard | ✅ `studio_plan`, `studio_storyboard`, `studio_apply {dryRun:true}` |
| direct_edit | ✅ `studio_auto_edit` |
| generate_variants, compare_variants | ✅★ `studio_auto_edit {variants}`, `studio_compare` |
| explain_edit | ✅★ `studio_timeline {explain:true}` |
| predict_edit_impact | ✅ `studio_edit {dryRun:true}`, `studio_estimate` |
| track_subject | ✅★ `studio_track_subject` |
| detect_continuity_errors | 🟡 `studio_review` |
| match_color | ✅ `studio_color_match` |
| restore_audio | ✅ `studio_audio_repair` |
| find_broll | 🟡 `studio_auto_broll {dryRun}` |
| analyze_gameplay | 🟡 `studio_highlights` |
| optimize_pacing | ✅ `studio_fit_duration`, `studio_silence`, `studio_beats` |
| inspect_full_render | ✅★ `studio_watch`, `studio_check` |
| repair_pipeline | ✅ `studio_watch {action:"fix"}` |
| visual_diff | 🟡 `studio_diff` (text), `studio_compare` (video) |
| branch_project | ✅ `studio_duplicate` |
| merge_edits | ✅★ `studio_merge_edits` |
| resume_job | ✅★ `studio_queue {action:"resume"}` |
| benchmark | ✅★ `tools/benchmark.mjs`, for developers, so not an agent tool |
| deliver_project | ✅ `studio_check`, `studio_publish_pack`, recipes |

## Experimental systems

| System | Status | |
| --- | --- | --- |
| Self-critic director | ✅ | `studio_watch`: measurements, not taste |
| Editing tournament | 🟡★ | Versions on one list of measurements, best value per row. Human choices are not remembered |
| Evidence-based editing | ✅★ | Per shot: author, rule, measurements |
| Recovery | ✅★ | Tested by killing the server during a render |
| Intent preservation | 🟡★ | Protected shots, merging without silent loss. Written instructions are not checked |

## Rules that do not change

Local first, no accounts, no paid services needed, originals are only read, no runtime dependencies, MIT. No invented
numbers about viewers, virality or quality.
