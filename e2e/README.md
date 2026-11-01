# End-to-end checks

These boot the real app in headless Chromium and exercise the parts a unit test
cannot: loading the self-hosted wasm + model, running pose detection on a real
person, retargeting onto a real rigged `.glb`, and writing the exported files
back out.

They use `playwright-core` and expect a Chromium already installed by Playwright.
They are kept out of `package.json` so a normal `npm install` stays light.

## Setup

```bash
npm i -D playwright-core
npx playwright-core install chromium   # browsers land in ~/.cache/ms-playwright
npm run build
npx vite preview --port 4173 --strictPort --host 127.0.0.1   # in one shell
```

Use `playwright-core`'s own installer, not `npx playwright`: only the core
package is a dependency, and `npx playwright` would pull the full bundled
package down rather than install into this project. If the `playwright-core`
bin is not on `node_modules/.bin` (older npm, or a checkout where the browser
was installed by hand), the same installer runs as
`node node_modules/playwright-core/cli.js install chromium`, and
`--dry-run` prints the versions and target paths without downloading anything.

## Run

```bash
node e2e/smoke.mjs                 # model boots, Character view renders, no console errors
node e2e/detect.mjs                # builds a video from a photo, detects 33 landmarks
node e2e/character.mjs             # loads a rigged .glb, follows the video, exports .glb + .webm
node e2e/app.mjs                   # the sample clip, the install manifest, offline boot
URL="http://127.0.0.1:4173/?delegate=cpu" node e2e/detect.mjs
node e2e/bench.mjs                 # raw MediaPipe speed, CPU vs GPU
```

Run them against your own footage instead of the fixtures:

```bash
VIDEO=~/movement.mp4 node e2e/character.mjs      # a real recording, real container
IMAGE=~/fullbody.jpg node e2e/character.mjs      # a different photo for the generated clip
CHARACTER=~/my-avatar.glb node e2e/character.mjs # your own rig, instead of Xbot
```

Every check drives the app through its own UI — the file inputs, the view
switch, the record button, the export buttons — so what is tested is what a user
gets, not a parallel implementation of it.

What cannot be seen from the DOM is read through `window.skelo`, a read-only
handle the app exposes (`state()`, `slots()`, `direction(slot)`, `aim(slot)`). It
reports the same numbers the renderer is using, so a check can compare the
direction a bone actually points with the direction the video's joints asked
for, rather than trusting that a screenshot looks about right.

### Fixtures

`fixtures/person.jpg` is a full-body photo, used by every motion check. The
scripts turn it into a short video *inside the browser* (`lib/make-video.mjs`),
so there is no ffmpeg dependency: the photo is drawn to a canvas with a tilting,
breathing motion, recorded with `MediaRecorder`, and the bytes are fed through
the app's real file input. Frames are pushed one at a time (a canvas
`captureStream(0)` with `requestFrame`), paced by a real timer, and the clip is
read back and rejected unless it decodes at the expected size and **visibly
moves** — two frames of it are compared pixel by pixel (a still clip measures
0.4 out of 255, a nudged one 8, the tilting one 23). Set `CLIP_REPORT=1` to see
that number. Override the photo with `IMAGE=/path/to/photo.jpg`.

`fixtures/*.glb` are rigged characters used by `character.mjs`:

| File | Why it is there |
| --- | --- |
| `Xbot.glb` | Mixamo rig — the common case, and the character the check runs on by default |
| `RobotExpressive.glb` | A rig with a different naming scheme (dot-separated sides, `UpperLeg.L`) and a bind pose five times as tall — the second character the check loads, so name matching cannot quietly be Mixamo-only |
| `static-triangle.gltf` | No skeleton at all: must be refused without taking the app down |

Override the character under test with `CHARACTER=/path/to/model.glb`. Note that
these are checked-in files, not downloads: a fixture that was fetched and came
back as an error page looks like a model to `ls` and only fails much later, so
if you add one, check its first four bytes are `glTF`.

`app.mjs` uses a third kind of fixture: `public/samples/walk.mp4`, the clip the
app itself ships to demonstrate with (real footage, CC BY 3.0, attribution beside
it). It is checked in because it is a product asset, not just a test input — and
because the sample button is a feature other people will press first.

Real assets are also worth testing against, and were: `Michelle.glb` (a Mixamo
rig downloaded from the three.js examples, 67 nodes, 65 joints) run with
`VIDEO=public/samples/walk.mp4` maps **16/16** slots, keeps every checked bone
within **0.01°** of the video's joint lines, and exports a 1.9 MB `.glb` carrying
1 animation and 16 animated channels on 65 joints. A `CesiumMan.glb` from the
Khronos sample assets — a real download with real bones, but named
`leg_joint_R_1`, `arm_joint_L_3` — is correctly **refused** (`2/16 bones`),
because no amount of name matching can tell a thigh from a shin there. That is
the failure mode the matcher should have, and it is worth re-checking with any
new rig you care about.

### Testing your own footage

The generated clip is a real photo moved by a canvas. It is enough to prove the
retarget follows the data, and it is *not* enough to prove the app survives your
recording: a phone clip is another container and codec, its length and frame rate
are whatever the phone chose, and the person in it moves faster and less
predictably than any animation. `VIDEO=/path/to/clip` puts a real recording
through the app's real file input instead, and every assertion downstream stays
exactly as it is — same pipeline, same 5° bound, same export checks.

Any container the browser can decode works. Tested end to end on this box:

| Source | What it covers | Result |
| --- | --- | --- |
| `.webm` / VP9 (the generator's own output, saved to a file) | screen recordings, anything MediaRecorder wrote — this WebM carries **no duration element**, so the clip is only measurable after the browser has read it to the end | tracked |
| `.mp4` / H.264 High, `yuv420p`, `+faststart` | the ordinary phone or camera export | `CHARACTER_OK`, every slot 0° |
| `.mp4` / H.264 with a 90° **display matrix** (landscape pixels, portrait playback) | how a phone actually writes a portrait video | reports itself as 480×717, not 716×480, and tracks 33/33 landmarks — the rotation is applied before the app draws the frame |

Before the app ever sees the file, `lib/probe-video.mjs` decodes it in its own
page and prints what is really in it:

```
SOURCE_VIDEO_FILE: ~/movement.mp4 240664 bytes · {"width":480,"height":717,"duration":5.06,"meanChange":22.95}
```

That line separates the two failure modes that the app's own messages cannot
tell apart. A clip that will not decode stops there, by name, before anything
else happens:

```
Error: the clip does not decode (PipelineStatus::DEMUXER_ERROR_COULD_NOT_OPEN: FFmpegDemuxer: open context failed)
    at probeVideo (e2e/lib/probe-video.mjs:121:29)
```

A clip that decodes and moves but contains nobody is the app's problem to
report, and it says so at the point a pose was expected: `NO_POSES:` with the
video element's own state, plus a note that the detector needs a whole body,
with arms and legs visible, filling a good part of the frame. Supplying a clip
is also the one case where "the person barely moved" can be the *input's* fault
rather than the app's, so that failure names the source clip too.

The generator's own output is validated by the same probe (`requireMotion: 1.5`,
against a measured 0.4 for a still clip and 8–23 for the moving ones), which is
why it can retry and a supplied clip is only described, never rejected for being
slow or still.

### What `app.mjs` asserts

The other checks prove the pipeline works. This one proves the thing someone
non-technical actually keeps:

- pressing **Play workout sample** with no file chosen decodes the bundled clip,
  plays it, and produces landmarks — and at least 15 of the 33 tracked points,
  so "the app opened" cannot pass for "the app works";
- `manifest.webmanifest` is served, parses, has `display: "standalone"`, and
  **every icon it names returns 200**, including a `maskable` one — a manifest
  that points at a missing file still opens the app, it just never installs;
- a service worker takes control, and its cache contains the shell, a `.wasm`
  and the pose model — the app reports the exact runtime files it loaded, so
  this is the set a real first visit would need;
- with `context.setOffline(true)` and a **reload**, the app boots from the cache,
  the sample plays again, and no console error is produced along the way.

That last step is the one that catches real bugs: hosts commonly answer with
`Vary: Origin`, and a module script sends an `Origin` header while the
install-time fetch that cached it did not — so `caches.match(request)` misses on
every subresource while the page-level `caches.match("/path")` still hits. The
worker uses `ignoreVary`, and this check is what would notice if it stopped.

### What `character.mjs` asserts

It is the one check that tries to falsify the retarget rather than just run it:

- the model maps **16/16** slots and is scaled so it renders 1.5–2.4 m tall
  (a centimetre-scale file that is scaled wrongly still passes every direction
  check, so the on-screen size is measured);
- for each bone that follows a joint line, the direction the character's bone
  actually points is within **5°** of the direction the video's joints asked
  for, across several frames. Both come from the same processed frame, so there
  is no latency to hide behind; it used to allow 12°, which was enough to pass
  a bone pointing the wrong way;
- the chest swings through the motion on *both* sides — the person moved, and
  the character moved with them. The source clip loops, and how far it advances
  between two processed frames depends on how loaded the machine is, so the
  check samples until the person has actually moved *and* the samples have
  landed on at least three different instants of the clip (up to 12 samples),
  rather than taking a fixed handful and hoping;
- the recorded take reaches the requested length, then the **Export .glb**
  button downloads a file whose glTF JSON really contains 1 animation, ≥16
  animated nodes and a skin;
- the **Export .webm video** button downloads a file that is a real WebM with a
  decodable video track;
- the built-in mannequin exports too, through the same code path;
- a model with no skeleton is refused politely and the app keeps running;
- a *second*, completely differently-rigged character loads through the same
  input, maps 16/16, renders at human height, still tracks the video within 5°,
  and clears the take it inherited (tracks name the old rig's bones).

Artifacts land in `e2e/out/` (git-ignored).

## Note for minimal containers

This box has no GUI libraries and no root, so Chromium was given its own
unpacked prefix. The rig is:

```bash
mkdir -p ~/.skelo-e2e && cd ~/.skelo-e2e
# download + extract the GUI libs (nspr nss libx11 libxcomposite libxdamage
# libxext libxfixes libxrandr alsa-lib atk at-spi2-core mesa libxcb libxkbcommon
# libglvnd libdrm …) into ./libs/usr/lib
echo 'export LD_LIBRARY_PATH="/home/$USER/.skelo-e2e/libs/usr/lib:/home/$USER/.skelo-e2e/libs/usr/lib64"' > env.sh
source env.sh
```

Then run the checks with `source ~/.skelo-e2e/env.sh` first.

A bare container also has no font configuration, which is not a cosmetic issue:
Chromium logs `Fontconfig error: Cannot load default config file`, renders no
glyphs (so screenshots look like empty boxes) and can die mid-run with
`FATAL:third_party/skia/src/ports/SkFontMgr_FontConfigInterface.cpp: Not
implemented`. Point it at the fonts that came with the unpacked libs:

```xml
<!-- ~/.skelo-e2e/fonts.conf -->
<fontconfig>
  <dir>/home/$USER/.skelo-e2e/libs/usr/share/fonts</dir>
  <cachedir>/home/$USER/.skelo-e2e/fontcache</cachedir>
</fontconfig>
```

```bash
export FONTCONFIG_FILE="$HOME/.skelo-e2e/fonts.conf"
```

Note that `sudo pacman -S --root`-style tricks do not work without root; use
`pacman -Sp <pkg>` to *print* the URLs and fetch them directly.

## Gotchas worth remembering

- **Do not let the compositor decide what goes in the fixture clip.**
  Generating the video inside the app's own page fails intermittently under
  SwiftShader: when the app is busy booting the pose model, `requestAnimationFrame`
  fires a couple of times a second and `MediaRecorder` captures almost nothing
  (a WebM header with a frame or two). The generator therefore runs in its own
  blank page and pushes each frame explicitly with `captureStream(0)` +
  `requestFrame()`.
- **"The clip is too short" is not a failure; "the clip is still" is.** Under
  load the recorder squeezes the same animation into a fraction of the time it
  took to draw (3 s of drawing has come back as 0.56 s). The whole swing is
  still in the file and the app loops it, so nothing is lost — which is why the
  check is a pixel comparison and not a duration. A clip holding one frame
  repeated is the nasty one: the app accepts it happily and the run fails much
  later on "the person barely moved", pointing at the detector, not the fixture.
- **`?delegate=cpu` matters here.** With WebGL emulated in software the GPU
  delegate is ~10× slower, so every check would crawl.
- **A service worker makes old builds sticky.** `vite preview` serves whatever
  is in `dist/`, but a browser that already installed the worker will keep
  serving the cached shell until the worker updates. The checks use a fresh
  browser context each run for exactly this reason; if you test by hand, use a
  private window or unregister the worker in devtools.
- **Offline checks need the worker to have finished.** `app.mjs` waits until the
  cache actually holds a wasm file and the model before going offline. Skipping
  that wait turns a capability check into a race that passes on a fast machine
  and fails on a loaded one.
- **A take is measured in video time.** Inference at a few frames per second
  means wall-clock waits do not correspond to clip length; the checks wait on
  the app's own counters instead.
- **MediaPipe logs `INFO:` through `console.error`**, so console-error checks
  filter those out.
