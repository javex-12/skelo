<p align="center">
  <img src="docs/logo.png" alt="Skelo Logo" width="420" />
</p>

<h1 align="center">Skelo — Browser 3D Motion Capture Studio</h1>

<p align="center">
  <strong>Turn video movement into real-time 3D character animation — 100% inside your browser.</strong><br>
  Zero server latency · Zero cloud subscription · 100% private on-device AI.
</p>

<p align="center">
  <a href="#features"><img src="https://img.shields.io/badge/MediaPipe-Pose%20Landmarker-blue?logo=google" alt="MediaPipe"></a>
  <a href="#architecture"><img src="https://img.shields.io/badge/Three.js-r170-black?logo=three.js" alt="Three.js"></a>
  <a href="#run-it"><img src="https://img.shields.io/badge/TypeScript-5.6-blue?logo=typescript" alt="TypeScript"></a>
  <a href="#run-it"><img src="https://img.shields.io/badge/Vite-6.0-646CFF?logo=vite" alt="Vite"></a>
  <a href="#privacy"><img src="https://img.shields.io/badge/Privacy-100%25%20On--Device-success" alt="Privacy"></a>
  <a href="#pwa"><img src="https://img.shields.io/badge/PWA-Offline%20Ready-orange" alt="PWA"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green" alt="MIT License"></a>
</p>

---

## 🎬 Live Studio Preview

<p align="center">
  <img src="docs/screenshot-hero.jpg" alt="Skelo Motion Capture Studio Hero" width="850" />
</p>

<p align="center">
  <img src="docs/screenshot-studio.jpg" alt="Skelo Studio in Action" width="850" />
</p>

> 🎥 **Demo Video:** [Watch the real-time demo in action (MP4)](docs/demo.mp4) or test with the 5 bundled sample clips directly in the studio!

---

## ✨ Key Features

- ⚡ **Real-Time 33-Keypoint Body Tracking**: Powered by Google MediaPipe Vision WebAssembly running on GPU/WebGL (with graceful CPU fallback).
- 🕺 **Production-Grade Humanoid Retargeting**: Automatically fits joint rotations onto 16-slot humanoid skeletons without manual IK rigging.
- 📐 **Authentic 3D Perspective & Depth**: Monocular Z-depth projection with natural perspective foreshortening (44° FOV), interactive mouse/touch orbit, and zoom controls.
- 🪑 **Seated & Half-Body WebCam Mode**: Automatically detects when knees/ankles are off-screen (e.g. sitting at a desk) and keeps legs stable in rest pose without distortion.
- 🦘 **Smart Jump Elevation & Grounding**: Detects vertical hip/ankle lift and elevates the character dynamically, maintaining contact shadows and floor landing.
- 🎭 **Curated 5-Character Library**: Ships with Michelle, Xbot Cyber, Tactical Soldier, Voltage Hero, and Vanguard.
- 📤 **Multi-Format Export**:
  - **Animated `.glb`**: Standard binary glTF with embedded keyframe tracks, ready to drop straight into **Blender, Unity, or Unreal Engine**.
  - **Video `.mp4`**: High-bitrate H.264/AVC1 video recording of your 3D performance.
  - **Video `.webm`**: Crisp VP8/VP9 web video recording.
- 🔒 **100% Private & On-Device**: Video frames never leave your machine. No accounts, no subscriptions, no cloud metering.
- 📱 **Installable Progressive Web App (PWA)**: Install directly from Chrome/Edge/Safari to your desktop or mobile home screen, running 100% offline.

---

## 🚀 Quick Start (1 Minute)

### Prerequisites
- Node.js 18+ and npm

### Installation

```bash
# Clone the repository
git clone https://github.com/cydercoder/skelo.git
cd skelo

# Install dependencies
npm install

# Start the local development server
npm run dev
```

Open `http://localhost:5173` in your browser. Click any of the **Test Clips** (Workout, Karate, Dance, Burpees, Walk) or press **Live Cam** to test your own movement!

### Building for Production

```bash
# Compile TypeScript and bundle production assets
npm run build

# Preview production build locally
npx vite preview
```

The production output in `dist/` is completely static and deployable to Vercel, Netlify, Cloudflare Pages, or GitHub Pages.

---

## ❓ What Do These Buttons Do?

### 🔴 What Does "Record Take" Do?
When you click **Record Take** (the red button in the bottom dock):
1. Skelo begins sampling 3D bone orientation quaternions and root elevation at 60 FPS in sync with video playback or live camera feed.
2. When you finish recording, you can export your motion in 3 versatile formats:
   - **Rigged `.glb`**: Exports the 3D character mesh with the recorded animation embedded as an `AnimationClip`. Open this file in Blender, Unity, or Unreal, and your character will immediately start moving!
   - **Video `.mp4`**: Exports an MP4 video of the 3D performance.
   - **Video `.webm`**: Exports a WebM video of the 3D performance.

### 📲 What Does "Install App" Do?
Skelo is engineered as an offline-first Progressive Web App:
- Clicking **Install App** installs Skelo onto your desktop (macOS, Windows, Linux) or mobile device (Android, iOS) as a standalone window without browser UI tabs or address bar.
- The service worker precaches all WebAssembly binaries and neural network models, allowing Skelo to run **100% offline** without any internet connection.

---

## 🧩 Architecture

```
                  ┌──────────────────────────────┐
                  │   Input Video / Live Cam     │
                  └──────────────┬───────────────┘
                                 │
                                 ▼
                  ┌──────────────────────────────┐
                  │ Google MediaPipe Vision WASM │  (33 3D Landmarks)
                  └──────────────┬───────────────┘
                                 │
                                 ▼
                  ┌──────────────────────────────┐
                  │      One Euro Filter         │  (Adaptive Jitter Removal)
                  └──────────────┬───────────────┘
                                 │
                                 ▼
                  ┌──────────────────────────────┐
                  │     Skeleton Retargeter      │  (Joint Angles → 16 Bones)
                  └──────────────┬───────────────┘
                                 │
                                 ▼
                  ┌──────────────────────────────┐
                  │   Three.js 3D Studio Stage   │  (Lighting, Orbit, Shadows)
                  └──────────────┬───────────────┘
                                 │
                 ┌───────────────┴───────────────┐
                 ▼                               ▼
       ┌───────────────────┐           ┌───────────────────┐
       │   Animated .glb   │           │ Video .mp4 / .webm│
       │ (Blender / Unity) │           │   (Social / Edit) │
       └───────────────────┘           └───────────────────┘
```

---

## 🗂️ Character Library & Custom Models

Skelo includes 5 professionally rigged humanoid models:
1. **Michelle**: Urban modern human character with natural proportions (Mixamo rig).
2. **Xbot Cyber**: High-contrast cybernetic android mannequin.
3. **Tactical Soldier**: Combat operative with military gear and boots.
4. **Voltage Hero**: Stylized superhero with high-top boots and armor.
5. **Vanguard**: Armored futuristic vanguard model.

### Bring Your Own Character (.glb)
Drop any humanoid `.glb` or `.gltf` file directly onto the 3D canvas:
- Compatible with **Mixamo, Ready Player Me, VRM, Unreal Engine, and Blender**.
- Bone names are matched automatically across three confidence tiers (canonical names, proxies, and hierarchy heuristics).
- Automatically refitted to stage height, floor-grounded, and oriented toward the camera.

---

## 🧪 Testing

Skelo comes with a comprehensive unit test suite:

```bash
# Run 46 unit tests with Vitest
npm test
```

Test coverage includes:
- **Filtering**: One Euro filter convergence, low-jitter smoothing, state resets.
- **Pose building**: Joint direction calculations, aspect ratio scaling, visibility checks.
- **Bone matching**: Slot heuristics across Mixamo, Ready Player Me, VRM, DAZ, and Blender rigs.
- **Retargeting**: Yaw damping, side-walk orientation, deep squat flexion, neck angle safety limits, bind pose preservation, idempotence.
- **Mocap orchestration**: Occlusion holding, jump tracking, grounded root clamping.
- **Character library**: Verification of all 5 bundled rigs (16/16 bone slots).

---

## ⚖️ License & Attribution

- **Source Code**: [MIT License](LICENSE)
- **Sample Footage**: See [`public/samples/ATTRIBUTION.md`](public/samples/ATTRIBUTION.md) for licenses (CC BY, CC BY-SA, MIT).
- **MediaPipe Runtime**: Apache 2.0 (Google LLC).
- **Characters**: Free non-commercial distribution under Mixamo / Sketchfab standard licenses.
