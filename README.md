# Skelo — Motion Capture Lab

**Copy the motion in a video onto a 3D character. Runs fully in your browser, on your device, with no GPU and no account.**

Skelo tracks a person in a video or live camera feed, fits a real 3D body pose to them, and retargets that motion onto a rigged humanoid. Record a take and export it as an animated `.glb` or a video.

<p align="center">
  <img src="docs/screenshot-hero.jpg" alt="Skelo home screen" width="880" />
</p>

<p align="center">
  <img src="docs/screenshot-studio.jpg" alt="Skelo split view: video and 3D character" width="880" />
</p>

---

## Features

- **2D-first 3D pose fitting.** Depth comes from fixed body proportions and time continuity, not from one noisy per-frame guess. See [How it works](#how-it-works).
- **16-slot humanoid retargeting.** Works with the bundled characters, Mixamo, Ready Player Me and Blender rigs. Bone names are matched automatically.
- **Three views.** Watch the tracked skeleton on the video, compare video and 3D side by side, or view only the 3D stage.
- **On-device and offline.** Models run in the browser with MediaPipe and WebAssembly. Install it as an app and it works with no network.
- **Live camera, upload, or samples.** Use the two bundled sample clips, drop in your own video, or use a webcam.
- **Record and export.** Save a take as an animated `.glb` for Blender, Unity or Unreal, or as `.mp4` / `.webm` video.
- **Stage and character tools.** Camera presets, stage themes, mirroring, smoothing, performance mode, and a character library.

---

## Quick start

Requirements: Node.js 18 or newer.

```bash
git clone https://github.com/javex-12/skelo.git
cd skelo
npm install
npm run dev
```

Open the local address that Vite prints (normally `http://localhost:5173`).

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the development server. |
| `npm run build` | Type-check and build the static site into `dist/`. |
| `npm run preview` | Serve the production build locally. |
| `npm test` | Run the unit tests with Vitest. |
| `npm run typecheck` | Run the TypeScript check only. |

The build output in `dist/` is static and can be hosted on any static host.

---

## Using Skelo

1. **Pick a source.** Choose a sample clip, upload a video, or turn on the live camera. A single person in the frame works best.
2. **Pick a character.** Open **Characters** to choose a bundled rig, or load your own `.glb`.
3. **Choose a view.** **Video** shows the detected skeleton over the video. **Split** shows the video and the character together. **3D** shows only the stage.
4. **Tune if needed.** Use the right panel for camera angle, stage theme, grid and mirror, smoothing, performance mode and overlay options.
5. **Record and export.** Press **Record take**, play the clip, press it again, then export an animated `.glb` or a video.

**Tips**

- Keep the whole body in frame. If the legs are out of frame, Skelo holds the legs steady instead of guessing.
- Smoothing removes jitter but adds a little lag. Fast clips look best with lower smoothing.
- Use **Low** performance mode on slow machines. The pose model and renderer will use less GPU and fewer pixels.

---

## How it works

```
 video / camera
      │
      ▼
 MediaPipe Pose Landmarker (WASM)  ──►  33 2D points + metric 3D hint
      │
      ▼
 One Euro filter                   ──►  steady 2D points
      │
      ▼
 PoseFitter (src/mocap/fit.ts)     ──►  3D joints on fixed body lengths
      │
      ▼
 Retargeter (src/mocap/retarget.ts)──►  bone rotations of the character
      │
      ▼
 Three.js stage  ──►  screen, recorded take, .glb / video export
```

### 2D-first 3D fitting

A single camera cannot measure depth directly. Skelo therefore treats the 2D joints as the truth and solves depth with three rules, in the same spirit as monocular mocap fitting tools:

1. **Fixed bone lengths.** Proportions are taken from MediaPipe's metric body model and shared across frames.
2. **Each joint stays on its camera ray.** A joint is placed on the line of sight through its 2D point, so the picture is matched exactly.
3. **Depth follows time.** For each bone there are two possible depths. Skelo picks the one that continues the previous frame, steered by the metric body hint, then smooths depth along the ray.

This is why a turned body gets a true 3D rotation: a shoulder line that looks short in the picture must be turned away from the camera. It also avoids the distorted, folded poses that come from trusting per-frame depth.

The torso frame is built from the fitted shoulder axis and the hips-to-chest line. The head follows the ear midpoint, not the nose, so the head does not tip forward.

One monocular trap gets special care: when the arms come forward (squat, reach, clasped hands), the 2D shoulder points pull inward and the fit reads that as a large body turn. Skelo only believes the part of a turn that the body width cannot explain, and smooths the torso a little from frame to frame. A frontal person stays frontal; a real profile turn still turns the character.

### Other parts

- **Smoothing:** a One Euro filter on the 2D points, depth smoothing in the fitter, and a light low-pass on the torso. The **Smoothing** slider changes the filter response.
- **Retargeting:** every bone is aimed along its 3D joint direction, relative to the character's own bind pose. Hinges get a roll hint when a limb is bent. A straight limb keeps its previous roll to avoid spinning.
- **Idle pose:** a relaxed standing pose, so characters wait naturally instead of showing a T-pose.
- **Export:** recorded takes store bone rotations and root motion as an `AnimationClip`. The `.glb` export embeds that clip in the character model.

---

## Project structure

```
index.html              app shell and panels
src/main.ts             app start-up, detection loop, UI wiring
src/style.css           layout and dark studio theme (one stylesheet)
src/draw.ts             2D skeleton overlay on the video
src/mocap/
  landmarks.ts          MediaPipe landmark indices
  pose.ts               landmark → joint helpers, idle standing pose
  fit.ts                2D-first 3D pose fitter
  filter.ts             One Euro filter
  retarget.ts           bone retargeting solver
  skeleton.ts           16-slot skeleton definition
  rig.ts                built-in procedural character
  character.ts          .glb loading, fitting and orientation
  humanoid.ts           bone-name matching for loaded rigs
  scene.ts              Three.js stage, lights, camera, themes
  mocap.ts              per-frame pipeline and grounding
  export.ts             take recording and .glb / canvas export
  library.ts            bundled character list
  *.test.ts             unit tests
public/
  characters/           bundled .glb characters
  models/               MediaPipe pose models
  wasm/                 MediaPipe runtime
  samples/              sample clips and attribution
  icons/, manifest      PWA assets
e2e/                    browser checks for the sample, manifest and offline mode
vite.config.ts          build config and offline service worker generator
```

---

## Testing

```bash
npm test
```

The unit tests cover the One Euro filter, pose helpers, the 3D pose fitter, humanoid bone matching, retargeting, character library rigs, and the mocap pipeline (occlusion holding, jumping, grounding, recording).

The checks in `e2e/` run against a built and served app. They verify the one-click sample, the install manifest, and an offline reload.

---

## Browser support and performance

- Works in current Chrome, Edge, Firefox and Safari. WebGL is needed for the 3D view.
- Runs on integrated graphics and CPU. For slow machines use **Low** performance mode.
- WebAssembly and the pose model are about 15 MB together. They are cached after the first load.

### Known limits

- Single-view depth is estimated. Fast spins, heavy occlusion, or a body cut off by the frame can still produce errors.
- Bone lengths of the character come from the model, so a character with very different proportions from the person will show different silhouette shapes.
- A take is linked to the character it was recorded on.

---

## Privacy

Video frames, camera images and motion data stay in the browser. Skelo has no server and no account. The only network requests are the app files, the local pose model, and the web font.

---

## Credits and license

- **Code:** [MIT License](LICENSE).
- **Pose estimation:** [MediaPipe Tasks Vision](https://developers.google.com/mediapipe) (Apache 2.0, Google LLC).
- **3D rendering:** [Three.js](https://threejs.org) (MIT).
- **Sample clips:** see [`public/samples/ATTRIBUTION.md`](public/samples/ATTRIBUTION.md).
- **Bundled characters:** Mixamo / Sketchfab free distribution terms; check each model's terms before commercial use.
- **Inspiration:** the 2D-first fitting approach is inspired by the monocular fitting pipeline of [EasyMocap](https://github.com/zju3dv/EasyMocap) (ZJU3DV). No EasyMocap code or model files are included in this repository.
