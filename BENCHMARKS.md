# Benchmarks

Measured with `tools/benchmark.mjs`, which makes its own test footage, runs the real server and the real FFmpeg, and
reads the finished files back. Nothing here is estimated. What was not run is listed as not run.

```bash
node tools/benchmark.mjs                    # everything, about 5 minutes on 2 cores
node tools/benchmark.mjs --quick            # about 1 minute, without 4K and the long recording
node tools/benchmark.mjs --out result.json  # also write the numbers to a file
```

It works in its own temporary folder and does not touch your projects. Results from other machines are welcome: open an
issue with the `--out` file.

## Version 0.15.0, 26 December 2026

Machine: 2 cores of an Intel Xeon at 2.30 GHz, 8 GB RAM, Linux, Node 22.24, FFmpeg 6.1.1, **software encoding**
(libx264). This is a small cloud machine, slower than a normal desktop. The full data is in
[docs/benchmarks](docs/benchmarks/2026-12-26-linux-2-core.json).

| What | Result |
| --- | --- |
| **Start** — server ready after launch, median of 5 | 96 ms |
| **Import** — 1080p60, 20 s, project with 3 shots | 86 ms |
| **Import** — 4K60, 8 s, project with 3 shots | 76 ms |
| **First preview** — 1080p60, from "create" to a finished file (19.4 s of edit) | 8.8 s |
| **First preview** — 4K60 (7.4 s of edit) | 6.2 s |
| **Analysis** — 1080p60: scenes, motion and sound | 4.3 s (4.7× real time) |
| **Analysis** — 4K60 | 7.0 s (1.1× real time) |
| **Render** — 1080p60 → 1080p60 | 22.7 s (0.85× real time) |
| **Render** — 4K60 → 2160p60 | 28.9 s (0.26× real time) |
| **Render** — 200 shots, 720p30 preview | 46.4 s (4.5× real time) |
| **Memory** — server and FFmpeg together, peak, 1080p60 render | 671 MiB |
| **Memory** — 4K60 render | 1507 MiB |
| **Frame precision** — 200 cuts, frames that are not the planned source frame | **0 of 6197** |
| **Frame precision** — length of the file against the plan | −0.07 frame |
| **Sync** — sound against picture at 206 flashes, median / p95 | 14.8 / 16.3 ms (one frame is 33.3 ms) |
| **Drift** — last third against first third of the edit | 0.23 ms |
| **Editing** — 200 shots, one trim saved as a revision, median of 20 | 19 ms |
| **Editing** — 200 shots, dry run with timeline and review, median of 20 | 8 ms |
| **Interchange** — 200 shots to FCPXML and back into a new project | 122 ms, 200 shots, same length |
| **Stop** — a running render, until the engine is free | 109 ms |
| **Recovery** — server killed during a render, until it renders again | 181 ms after the restart |
| **Tracking** — one subject through 10 s of 720p | 2.3 s |
| **Tracking** — distance to the real middle of the subject, median / p95 | 1.7 / 3.2 px at 1280 px wide |
| **Long recording** — 60 minutes at 360p, full analysis | 46 s, at most 189 MiB |
| **Multicam** — two cameras of 5 minutes, synchronised by sound | 1.4 s, offset exact to 0.01 s |
| **Agents** — full tool list (71 tools) | 89,247 bytes, about 22k tokens |
| **Agents** — short list (`AI_EDIT_STUDIO_TOOLS=core`, 30 tools) | 46,266 bytes, about 12k tokens |
| **Agents** — answer of `studio_edit` with 200 shots | 1.3 kB (the whole project is 110 kB) |
| **Agents** — calls from raw footage to a checked file | 4, plus one wait per 280 s of rendering |

Token counts are bytes divided by four, not a tokenizer.

### What the frame test found

The first run of this benchmark, on the code before this release, had 413 of 1239 frames that were **one frame late**:
a third of all frames, always by exactly one. Times are stored in milliseconds; frame 68 at 30 fps starts at 2.26667 s
and is stored as 2.267, and FFmpeg then skipped that frame. 0.15.0 seeks a little earlier.
`test/frame-accuracy.test.mjs` guards it.

### How to read the tracking number

The tracking test uses one clear drawn subject on a moving background. It shows that the arithmetic is right. It does
not predict faces in real footage: people turn, blur and walk behind things. Look at the check picture.

## Not run

| Test | Why |
| --- | --- |
| NVENC, NVDEC, CUDA, AMD AMF, Intel Quick Sync, and video memory | No graphics card in this machine |
| Windows with an RTX 5080, a 12-core AMD processor and 64 GB of RAM | Not available. The CI runs the tests on Windows, without a graphics card and without timing |
| 60 fps playback in the browser preview | Needs a real screen and graphics card |
| 8K footage | Not enough memory here |
| Caption quality (word error rate) | Needs a speech model and a checked transcript |
| Files opened in Premiere Pro, DaVinci Resolve and Final Cut Pro | Not installed. FCPXML was checked against Apple's DTD, and OTIO with the reference library |
| The same tasks in other editors | Not run, so there is no speed comparison with other products here |

To fill in the first two rows, run `node tools/benchmark.mjs --out rtx5080.json` on that PC.
