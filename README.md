# Skelo

Skelo copies a real person's movement from a video onto a 3D character you choose —
entirely in the browser. No paid AI service, no server, no cost per user.

**Get it as an app:** open the site and press **⤓ Install app** in the header
(or the install icon in Chrome/Edge's address bar; on iPhone and iPad, Share →
*Add to Home Screen*). It then opens full screen from the dock or home screen,
and keeps working with no network. No account, no app store, no download page.

**Nothing to try it with?** Press **▶ Play the sample.** A real six-second clip
of someone walking on a beach ships with the app, so the character starts moving
without a file dialog. That is also the quickest way to check the app on a new
machine, and the quickest way to see whether *your* machine is fast enough.

## Demo

![Skelo reading the real beach clip, then walking the 3D character](docs/demo.gif)

The recording is the app itself, not a mock-up: **▶ Play the sample**, the trace
view over the real footage, then the same motion on the built-in mannequin. It
was recorded on a CPU-only machine, so the pose updates are visibly choppy — on
a laptop with a real GPU the character is smoother.

- [Watch the 25-second demo (mp4, 0.6 MB)](docs/demo.mp4)
- [Trace view](docs/screenshot-trace.png) ·
  [Character view](docs/screenshot.png) ·
  [Empty state](docs/screenshot-empty.png)

## What works today

Upload a clip (or use your camera), then move through three steps:

| Step | What it does | Brief step |
| --- | --- | --- |
| **Trace** | Finds the body and draws the 33 landmarks + skeleton over the video | 1–2 |
| **Character** | Retargets that motion onto a rigged 3D humanoid in a lit scene — the built-in mannequin, or a `.glb` you drop in | 3–8 |
| **Take** | Records the motion, then exports it as an animated `.glb` or records the 3D view as a `.webm` | 9 |

The pipeline is:

```
video → landmarks → clean the points → bone rotations → 3D character → animated .glb
        (MediaPipe)  (One Euro Filter)   (retargeter)    (Three.js)      (GLTFExporter)
```

Everything runs on the user's device. The MediaPipe wasm runtime and the pose model
are **self-hosted** under `public/`, so nothing is fetched from a third-party CDN at
runtime and no frame ever leaves the machine.

Occlusion is handled: a landmark the model can't see is *held* at its last good
value instead of snapping, and confidence is shown as colour in the trace view.

## Where this fits — and the gap it is built for

Researched in October 2026. The reference point is Unreal Engine, because that is
where this feature exists commercially.

Unreal's route to the same result is **MetaHuman Animator**. Single-camera ("mono
video") capture needs Unreal Engine 5.8 or later, the MetaHuman plugin, and the
Live Link Hub / Capture Manager tooling; the high-quality face pipeline wants an
iPhone 12 or newer with a depth sensor, or a head-mounted stereo camera, plus a
desktop PC. Live Link Face, the capture app, is iPhone-only for that workflow. It
is superb at faces and MetaHumans, and it is a desktop workstation pipeline.

The cloud mocap services are closer to Skelo's job — and they all meter it:

| Tool | How it runs | What it costs or limits |
| --- | --- | --- |
| Rokoko Vision | upload, processed in the cloud | free trial is 30 s of video a month; 600 s/month on a paid plan |
| Plask | upload, processed in the cloud | subscription; exports FBX / BVH / GLB |
| Move.ai | upload, processed in the cloud | sold by minutes, roughly $144/year for the entry tier |
| DeepMotion, QuickMagic, Pixcap | upload, processed in the cloud | a few seconds a day free, then paid minutes |

What that leaves open — and what this app is made of:

| Gap | What Skelo does instead |
| --- | --- |
| Every frame is uploaded to someone's server | nothing leaves the device: the pose runtime and model are self-hosted, precached, and the whole app runs with the network switched off |
| A monthly quota decides how much you can animate | no quota, no account, no watermark; a take costs your own CPU and nothing else |
| A phone is a capture device, not an editor | the same installable app runs on a phone, a tablet or a laptop |
| "Install" means a desktop app or a headset | installs from the browser in two clicks, then opens offline |
| The output is a take inside a subscription | exports a standard `.glb` with the animation baked onto the bones, which Blender, Unity and Unreal all import |

The honest counterweight: Unreal and the paid services capture **fingers and
face**, and solve foot planting and root travel. Thirty-three landmarks cannot see
a finger or which way a palm faces, and this retarget is rotation-only (see
*Known limitations*). Skelo is not a replacement for a face pipeline. It is the
zero-friction tool for body motion — the gap is a non-technical creator turning a
clip into an animated character with no account, no GPU workstation and no quota.

## Bring your own character

Drop a rigged `.glb` or `.gltf` onto the stage (or use the picker), and Skelo
drives it instead of the mannequin. It has to work that out for itself, because
there is no standard skeleton:

- **Bones are matched by name**, in three confidence tiers — canonical names
  (`LeftUpLeg`, `LeftArm`, `Hips`), good proxies (`Spine` for the torso, `Ankle`
  for the foot), and last-resort guesses (`LeftClavicle` for an upper arm) that
  only fill a slot no better bone claimed. Fingers, twist bones and IK helpers
  are ignored. The status bar says how it went: *Mixamo rig · 16/16 bones*.
- **The bind pose is measured, not assumed.** Rest direction of each bone is read
  off the loaded hierarchy, along with which way the model faces, so a T-pose
  Mixamo download, a relaxed Ready Player Me avatar, a VRM, a UE mannequin and a
  30 cm-tall glTF all end up pointing the same way. Only the difference from the
  bind pose is applied — hence "retargeting" and not "copying rotations".
- **It is refitted to the stage**: rotated to face the camera, scaled to human
  height and stood on the floor, all from measurements of the file itself.

A model with no skeleton, or one that does not look humanoid, is refused with a
message saying so, and leaves the current character alone.

## Take it away

**Record take** samples the character's bone rotations. The timing comes from the
*video's* clock, not the wall clock, so a take is as long as the clip was even
when inference is running at a few frames per second.

- **Export .glb** writes the character *and* its animation as one binary glTF.
  It opens in Blender, Unity or any glTF viewer already animated — the mocap goes
  out the way it came in.
- **Export .webm video** records the live 3D view itself, for when a clip is what
  you need rather than data.

## Run it

```bash
npm install
npm run dev        # open the printed localhost URL
npm run build      # static site -> dist/  (deployable to Vercel as-is)
npm test           # unit tests
```

`npm run build` also writes `dist/sw.js`, generated from the files the build
actually produced (see `vite.config.ts`). It precaches the shell, then the app
hands the worker the exact `/wasm/…` build and `/models/…` file it loaded, so a
first visit is enough for the app to open offline afterwards. That is why the
install check drives a page offline instead of trusting the manifest.

Deploying is static hosting: `dist/` is the whole app. Installation needs a
secure context, which means `https://` in production or `localhost` while
developing — `vite preview` on `127.0.0.1` qualifies.

URL options:

- `?delegate=cpu` — force the CPU backend. Use this if the 3D/pose feels slow on a
  machine without a real GPU (see *Performance* below).
- `?character=<url>` — deep-link a `.glb` to load on boot.

## Layout

```
src/
  main.ts            app wiring: video/camera, detection loop, views, takes, export
  draw.ts            2D landmark + skeleton renderer (coloured by confidence)
  mocap/
    filter.ts        One Euro Filter (brief step 6: smoothing)
    landmarks.ts     the 33 MediaPipe landmark indices
    pose.ts          landmarks → named 3D joints (brief step 4: points → angles)
    skeleton.ts      the 16 slots any character must fill; rest pose and aims
    humanoid.ts      bone-name detection: which bone plays which slot (brief step 8)
    character.ts     load a .glb, measure its bind pose, fit it to the stage
    retarget.ts      aim an arbitrary skeleton's bones at the data's joint lines
    rig.ts           the built-in procedural mannequin (also a PoseTarget)
    export.ts        record a take; write .glb via GLTFExporter, .webm via MediaRecorder
    scene.ts         Three.js floor, lights, template background
    mocap.ts         orchestrates cleaning → angles → bones, with occlusion holding
public/
  wasm/              self-hosted MediaPipe runtime
  models/            pose_landmarker_lite.task
  samples/           the one-click demo clip (+ its attribution)
  icons/             install icons, generated by scripts/make-icons.mjs
  manifest.webmanifest
vite.config.ts       build config + the service worker generator
e2e/                 Playwright end-to-end checks (see e2e/README.md)
docs/                the demo recording and screenshots used above
scripts/             repo chores: install icons, and the demo recorder
```

`PoseTarget` is the seam: the mannequin and a loaded character both implement it,
so the pipeline neither knows nor cares which one it is driving.

## Tests

`npm test` runs 35 unit tests (vitest, 5 files) over the parts that can be tested
without a browser:

- **filter** — converges on a constant, reduces jitter, resets cleanly
- **pose** — hip-centred origin, handedness (`+X` = the person's left), leg
  direction, low-visibility reporting
- **humanoid** — name tokenising, and detection across Mixamo, Ready Player Me /
  VRM, Unreal, DAZ and dot-suffixed robot names; it never fills a sided slot from
  the other side, and it rejects a static model and a top-heavy skeleton with no
  legs
- **retarget** — the mannequin stands on the floor and follows the data's joint
  directions; and a loaded skeleton with *different* bone names and different
  rest directions follows the same data to within a few degrees. That last one
  runs three times: with the model facing the camera, turned a half turn, and
  turned sideways inside its container. It is not padding — a model that already
  faces the camera leaves the container at identity, and the frame bugs that
  hid there point every arm and leg straight down, which is all the looser
  checks ever asked for.
- **mocap** — holds a joint through occlusion, follows a visible one, and swaps
  targets without dragging old state along

`e2e/app.mjs` covers the change from "a page" to "an app": it presses the
sample button with no file at all, validates the install manifest and every icon
it points at, waits until the worker has the shell, the pose runtime and the
model in its cache, then puts the browser offline, reloads, and requires the app
to boot and animate the sample again. A manifest that looks right and a worker
that never caches the wasm both pass a shallow check; this one does not.

`e2e/character.mjs` is the check that can actually falsify all of this: in
headless Chromium it loads a real Mixamo `.glb`, feeds a real video of a real
person, and asserts bone-by-bone that the character follows the video's joints
(within 5° — both sides are read from the same processed frame, so there is no
latency to hide a wrong direction behind), then exports and re-reads the `.glb`
and the `.webm`. It then repeats the retarget check on a second character with a
different naming scheme and a different bind pose (the three.js robot), because
a matcher — or a retargeter — that only works on Mixamo would pass everything
above. `VIDEO=`, `CHARACTER=` and `IMAGE=` point the same checks at your own
recording, rig and photo instead of the fixtures. See `e2e/README.md` for how it
works, what it asserts, and what has already been verified with real footage.

## Test it with your own stuff

The quickest honest test is the app itself, with your own material:

```bash
npm run dev
```

1. **Source** — drop in a clip, or press *Use camera* and stand back. A whole
   body, arms and legs in frame, filling a good part of the picture is what the
   detector needs; anything from a phone works as-is, including portrait video
   shot with rotation metadata.
2. **Character** — leave the mannequin, or load your own `.glb`/`.gltf`. The
   status line reports what it made of the skeleton: *Mixamo rig · 16/16 bones*.
3. **Take** — *Record take*, move, stop. *Export .glb* writes the character with
   its animation; *Export .webm video* records the 3D view.
4. Check what came out: the `.glb` opens already animated in Blender, in the
   [three.js editor](https://threejs.org/editor/) or in any glTF viewer, and
   `ffprobe exported.webm` reads the recording back.

For a repeatable pass over your own material, the end-to-end checks take the
same inputs as environment variables — a real recording instead of the generated
clip, your own photo, your own rig:

```bash
npm run build && npx vite preview --port 4173 --strictPort --host 127.0.0.1

VIDEO=~/movement.mp4  node e2e/character.mjs   # your footage, whole check
CHARACTER=~/avatar.glb node e2e/character.mjs  # your rig, whole check
IMAGE=~/fullbody.jpg  node e2e/detect.mjs      # your photo, detection only
```

`VIDEO=` decodes your file before the app sees it and prints what is really in
it — size, length, and how much the picture changes — so "your clip is broken"
and "the detector found nobody" cannot be confused for one another. See
`e2e/README.md` for what has been verified with real footage, and what a failure
at each stage means.

## Performance (measured)

Model inference per frame, on a 4-thread Intel i5-6300U under load:

| Backend | Per inference |
| --- | --- |
| CPU | ~190–390 ms |
| GPU (software GL / SwiftShader) | ~3.5 s |

**The GPU delegate is ~10× slower than CPU when WebGL is emulated in software.**
Skelo prefers GPU because that is right on real hardware, but if a machine has no
real GPU, `?delegate=cpu` is dramatically faster. The active backend is shown in
the status line.

Retargeting itself is not the bottleneck: the per-frame solve is O(16) on a
16-bone rig, versus hundreds of milliseconds for the model.

## Known limitations (honest list)

- **Rotation only.** Bones keep fixed lengths and are aimed at the data's joint
  directions, so the character bends and swings but cannot crouch or change
  height. Real limb-length retargeting needs scaling, and foot planting needs IK.
- **Foot sliding** is not solved yet (brief step 7). The feet follow the data but
  the data does not know where the floor is.
- **Walks in place.** The skeleton is hip-centred, so the character does not travel
  across the scene. A moving camera (stage 4) is a separate problem.
- **Depth is guessed.** `z` is MediaPipe's hip-relative estimate — the weak axis, as
  the brief warns. Only *directions* are used, so it adds sway, not accuracy.
- **Hands and head follow their parent** rather than being oriented: no pair of the
  33 landmarks can say which way a palm faces. Fingers are never animated — a
  model's finger bones are deliberately left at their bind values.
- **One person at a time.** The model can see two poses; the character is driven by
  the first.
- **Compressed models are not supported.** Draco- and meshopt-compressed `.glb`
  files are refused with a message telling you to export uncompressed.
- **Takes are capped.** 4000 samples, a bit over a minute at 60 fps; the recorder
  stops adding frames after that rather than growing without bound.
- **A take belongs to its character.** Switching characters clears it, because its
  tracks name the old rig's bones.
- **The pose runtime is big.** MediaPipe's `tasks-vision` package ships ~38 MB of
  wasm (three builds, one per SIMD/module flavour) and the model is another
  5.6 MB. Over the wire that compresses to a few MB, but it is the reason the
  app is precached behind a service worker rather than fetched on every visit.
- **Install needs a secure context.** `https://` in production, `localhost` in
  development. A plain `http://` LAN address, where phones usually point at a
  dev machine, cannot install or register a worker.
- **Offline means after the first visit.** The shell is precached on install; the
  wasm and model are cached once the app has booted once. A brand-new browser
  with no network has nothing to read.

## Credits and licences

The code is MIT (see `LICENSE`). The bundled assets keep their own licences:

- **`public/samples/walk.mp4`** — *Walking in the sands* by sgu18ify, **CC BY 3.0**,
  trimmed and re-encoded; the full attribution is in
  `public/samples/ATTRIBUTION.md`.
- **Pose model and runtime** (`public/wasm`, `public/models`) — Google's
  MediaPipe `tasks-vision`, **Apache 2.0**, self-hosted so nothing is fetched from
  a third-party CDN at runtime.
- **End-to-end fixtures** (`e2e/fixtures/*.glb`) — third-party characters used
  only for testing; sources are listed in `e2e/README.md`. They are not part of
  what the app ships.

Trade names (Unreal, MetaHuman, Rokoko, Plask, Move.ai, DeepMotion) belong to
their owners and are used here only to describe what was compared.
