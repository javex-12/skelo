import * as THREE from "three";

/** Scene presets. A look that suits the clip is worth more than a colour picker. */
export type ThemeName = "studio" | "grid" | "night" | "paper";
export type CameraView = "front" | "three-quarter" | "side" | "top" | "wide";

interface Theme {
  background: number;
  floor: number;
  wall: number;
  grid: number;
  gridSub: number;
  fog: number;
  key: number;
  hemi: number;
  rim: number;
  gridOpacity: number;
}

const THEMES: Record<ThemeName, Theme> = {
  // Sleek dark studio: deep navy vignette matching the modern UI
  studio: {
    background: 0x0c0f1d,
    floor: 0x161d31,
    wall: 0x101526,
    grid: 0x33456c,
    gridSub: 0x1c2640,
    fog: 0x0c0f1d,
    key: 2.3,
    hemi: 1.25,
    rim: 1.3,
    gridOpacity: 0.45,
  },
  grid: {
    background: 0x071118,
    floor: 0x0b1a24,
    wall: 0x08151f,
    grid: 0x225c6e,
    gridSub: 0x102f38,
    fog: 0x071118,
    key: 1.9,
    hemi: 1.1,
    rim: 1.4,
    gridOpacity: 0.85,
  },
  night: {
    background: 0x04050a,
    floor: 0x080a12,
    wall: 0x060810,
    grid: 0x1b2848,
    gridSub: 0x0c1220,
    fog: 0x04050a,
    key: 1.4,
    hemi: 0.75,
    rim: 1.8,
    gridOpacity: 0.65,
  },
  // Bright seamless paper studio
  paper: {
    background: 0xe8ecf3,
    floor: 0xdde3eb,
    wall: 0xe1e6ee,
    grid: 0xb8c2d1,
    gridSub: 0xd0d7e2,
    fog: 0xe8ecf3,
    key: 2.4,
    hemi: 1.4,
    rim: 0.6,
    gridOpacity: 0.45,
  },
};

const VIEWS: Record<CameraView, { position: [number, number, number]; look: [number, number, number] }> = {
  front: { position: [0, 1.35, 3.5], look: [0, 0.95, 0] },
  "three-quarter": { position: [2.3, 1.55, 3.1], look: [0, 0.95, 0] },
  side: { position: [3.8, 1.4, 0.2], look: [0, 0.95, 0] },
  top: { position: [0, 4.2, 1.8], look: [0, 0.9, 0] },
  wide: { position: [0, 1.5, 5.0], look: [0, 0.95, 0] },
};

function makeRadialShadowTexture(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, "rgba(0, 0, 0, 0.7)");
    grad.addColorStop(0.35, "rgba(0, 0, 0, 0.45)");
    grad.addColorStop(0.7, "rgba(0, 0, 0, 0.15)");
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural high-resolution studio floor texture:
 * Realistic dark studio stage material with subtle micro-grain,
 * authentic concentric calibration rings with fine dashes,
 * subtle stage quadrant crosshairs, and edge ambient occlusion falloff.
 */
function makeStudioFloorTexture(floorColorHex: number): THREE.Texture {
  const size = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new THREE.Texture();
  const center = size / 2;

  const color = new THREE.Color(floorColorHex);
  const rgb = `${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)}`;

  const bgGrad = ctx.createRadialGradient(center, center, 0, center, center, center);
  bgGrad.addColorStop(0, `rgb(${Math.min(255, Math.round(color.r * 280))}, ${Math.min(255, Math.round(color.g * 280))}, ${Math.min(255, Math.round(color.b * 280))})`);
  bgGrad.addColorStop(0.65, `rgb(${rgb})`);
  bgGrad.addColorStop(1, `rgb(${Math.round(color.r * 180)}, ${Math.round(color.g * 180)}, ${Math.round(color.b * 180)})`);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, size, size);

  // Micro-surface noise grain
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const noise = (Math.random() - 0.5) * 12;
    data[i] = Math.min(255, Math.max(0, data[i] + noise));
    data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + noise));
    data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + noise));
  }
  ctx.putImageData(imgData, 0, 0);

  // Concentric motion capture volume rings
  ctx.strokeStyle = "rgba(255, 255, 255, 0.085)";
  ctx.lineWidth = 2;
  [120, 240, 360, 460].forEach((radius, idx) => {
    ctx.beginPath();
    if (idx % 2 === 1) ctx.setLineDash([8, 8]);
    else ctx.setLineDash([]);
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    ctx.stroke();
  });

  // Crosshair center lines
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(center - 50, center);
  ctx.lineTo(center + 50, center);
  ctx.moveTo(center, center - 50);
  ctx.lineTo(center, center + 50);
  ctx.stroke();

  // Edge metallic rim vignette
  const rimVignette = ctx.createRadialGradient(center, center, 440, center, center, 510);
  rimVignette.addColorStop(0, "rgba(0, 0, 0, 0)");
  rimVignette.addColorStop(0.85, "rgba(0, 0, 0, 0.35)");
  rimVignette.addColorStop(1, "rgba(0, 0, 0, 0.7)");
  ctx.fillStyle = rimVignette;
  ctx.beginPath();
  ctx.arc(center, center, 510, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Micro-surface roughness map: gives realistic specular highlights under studio lights
 */
function makeFloorRoughnessTexture(): THREE.Texture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new THREE.Texture();
  ctx.fillStyle = "#888888";
  ctx.fillRect(0, 0, size, size);

  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const val = 110 + Math.floor(Math.random() * 40);
    data[i] = val;
    data[i + 1] = val;
    data[i + 2] = val;
  }
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural cyclorama wall texture: seamless photography backdrop with soft lighting bloom
 */
function makeStudioWallTexture(wallColorHex: number): THREE.Texture {
  const width = 1024;
  const height = 512;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new THREE.Texture();

  const color = new THREE.Color(wallColorHex);
  const rgb = `${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)}`;

  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, `rgb(${Math.min(255, Math.round(color.r * 320))}, ${Math.min(255, Math.round(color.g * 320))}, ${Math.min(255, Math.round(color.b * 320))})`);
  grad.addColorStop(0.5, `rgb(${rgb})`);
  grad.addColorStop(1, `rgb(${Math.round(color.r * 160)}, ${Math.round(color.g * 160)}, ${Math.round(color.b * 160)})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Soft photographic spotlight halo behind subject
  const halo = ctx.createRadialGradient(width / 2, height * 0.45, 0, width / 2, height * 0.45, width * 0.48);
  halo.addColorStop(0, "rgba(130, 160, 220, 0.16)");
  halo.addColorStop(0.5, "rgba(90, 120, 180, 0.06)");
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const noise = (Math.random() - 0.5) * 8;
    data[i] = Math.min(255, Math.max(0, data[i] + noise));
    data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + noise));
    data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + noise));
  }
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * A small lit stage: floor, grid, background and a camera that can be driven
 * from the UI. Camera changes are eased instead of snapped — a jump cut between
 * two views makes it hard to tell whether the keys you pressed did anything.
 */
export class Scene3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly floor: THREE.Mesh;
  private readonly stagePlatform: THREE.Group;
  private readonly wall: THREE.Group;
  private readonly contactShadow: THREE.Mesh;
  private readonly grid: THREE.GridHelper;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly theme: Theme;

  private readonly targetPosition = new THREE.Vector3();
  private readonly targetLook = new THREE.Vector3();
  private readonly look = new THREE.Vector3(0, 0.95, 0);
  private azimuth = 0;
  private orbit = false;
  private elapsed = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.theme = THEMES.studio;
    this.scene.background = new THREE.Color(this.theme.background);
    this.scene.fog = new THREE.Fog(this.theme.fog, 10, 30);

    this.camera = new THREE.PerspectiveCamera(44, 1, 0.1, 80);
    this.camera.position.set(...VIEWS.front.position);
    this.targetPosition.copy(this.camera.position);
    this.targetLook.copy(this.look);
    this.camera.lookAt(this.look);

    // Interactive 3D orbit, perspective rotate & zoom controls
    let isDragging = false;
    let prevX = 0;
    let prevY = 0;

    canvas.addEventListener("pointerdown", (e) => {
      isDragging = true;
      prevX = e.clientX;
      prevY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!isDragging) return;
      const dx = e.clientX - prevX;
      const dy = e.clientY - prevY;
      prevX = e.clientX;
      prevY = e.clientY;

      this.orbit = false; // User interaction cancels auto-orbit
      const offset = this.targetPosition.clone().sub(this.targetLook);
      const radius = offset.length() || 3.4;
      let theta = Math.atan2(offset.x, offset.z);
      let phi = Math.acos(Math.max(-0.99, Math.min(0.99, offset.y / radius)));

      theta -= dx * 0.007;
      phi = Math.max(0.12, Math.min(Math.PI / 2 - 0.04, phi - dy * 0.007));

      this.targetPosition.set(
        this.targetLook.x + radius * Math.sin(phi) * Math.sin(theta),
        this.targetLook.y + radius * Math.cos(phi),
        this.targetLook.z + radius * Math.sin(phi) * Math.cos(theta),
      );
    });

    const onPointerUp = (e: PointerEvent) => {
      if (isDragging) {
        isDragging = false;
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {}
      }
    };
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const offset = this.targetPosition.clone().sub(this.targetLook);
        let radius = offset.length();
        radius = Math.max(1.5, Math.min(7.2, radius + e.deltaY * 0.003));
        offset.normalize().multiplyScalar(radius);
        this.targetPosition.copy(this.targetLook).add(offset);
      },
      { passive: false },
    );

    this.hemi = new THREE.HemisphereLight(0xcddcff, 0x10141c, this.theme.hemi);
    this.scene.add(this.hemi);
    this.keyLight = new THREE.DirectionalLight(0xffffff, this.theme.key);
    this.keyLight.position.set(2.6, 4.5, 3.4);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.width = 1024;
    this.keyLight.shadow.mapSize.height = 1024;
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 16;
    this.keyLight.shadow.bias = -0.0005;
    this.scene.add(this.keyLight);
    this.rimLight = new THREE.DirectionalLight(0x8fd8ff, this.theme.rim);
    this.rimLight.position.set(-3.2, 2.4, -2.2);
    this.scene.add(this.rimLight);

    // Studio backdrop wash light creates that subtle photographic glow behind character
    const wallLight = new THREE.SpotLight(0x5a729e, 1.8, 16, Math.PI / 3, 0.7, 1);
    wallLight.position.set(0, 4.2, 0.5);
    wallLight.target.position.set(0, 2.0, -4.2);
    this.scene.add(wallLight);
    this.scene.add(wallLight.target);

    // Solid rigid stage floor platform with bevel edge
    const stagePlatform = new THREE.Group();
    const platformGeo = new THREE.CylinderGeometry(5.8, 6.0, 0.16, 64);
    const platformMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: makeStudioFloorTexture(this.theme.floor),
      roughnessMap: makeFloorRoughnessTexture(),
      roughness: 0.48,
      metalness: 0.12,
    });
    const platformMesh = new THREE.Mesh(platformGeo, platformMat);
    platformMesh.position.set(0, -0.08, 0);
    platformMesh.receiveShadow = true;
    stagePlatform.add(platformMesh);

    // Metallic chamfer rim accent
    const rimGeo = new THREE.TorusGeometry(5.8, 0.04, 16, 64);
    rimGeo.rotateX(Math.PI / 2);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0x485878,
      roughness: 0.28,
      metalness: 0.65,
    });
    const rimMesh = new THREE.Mesh(rimGeo, rimMat);
    rimMesh.position.set(0, 0.001, 0);
    stagePlatform.add(rimMesh);

    // Ground stage platform mesh reference for color theming
    this.stagePlatform = stagePlatform;
    this.floor = platformMesh;
    this.scene.add(stagePlatform);

    // Studio curved backdrop cyclorama wall
    const wallGroup = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: makeStudioWallTexture(this.theme.wall),
      roughness: 0.88,
      metalness: 0.02,
    });
    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(26, 12), wallMat);
    backWall.position.set(0, 5.5, -4.2);
    backWall.receiveShadow = true;
    wallGroup.add(backWall);

    const coveGeo = new THREE.CylinderGeometry(1.8, 1.8, 26, 32, 1, true, -Math.PI / 2, Math.PI / 2);
    coveGeo.rotateZ(Math.PI / 2);
    const cove = new THREE.Mesh(coveGeo, wallMat);
    cove.position.set(0, 0.9, -3.3);
    cove.receiveShadow = true;
    wallGroup.add(cove);

    this.wall = wallGroup;
    this.scene.add(this.wall);

    // Dynamic grounded contact shadow underneath character
    const shadowGeo = new THREE.PlaneGeometry(2.4, 2.4);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: makeRadialShadowTexture(),
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.rotation.x = -Math.PI / 2;
    this.contactShadow.position.set(0, 0.002, 0);
    this.scene.add(this.contactShadow);

    this.grid = new THREE.GridHelper(10, 10, this.theme.grid, this.theme.gridSub);
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = this.theme.gridOpacity;
    this.grid.position.y = 0.003;
    this.scene.add(this.grid);
  }

  add(object: THREE.Object3D): void {
    object.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    this.scene.add(object);
  }

  remove(object: THREE.Object3D): void {
    this.scene.remove(object);
  }

  setTheme(name: ThemeName): void {
    const theme = THEMES[name] ?? THEMES.studio;
    (this.scene.background as THREE.Color).setHex(theme.background);
    (this.scene.fog as THREE.Fog).color.setHex(theme.fog);
    const floorMat = this.floor.material as THREE.MeshStandardMaterial;
    floorMat.map = makeStudioFloorTexture(theme.floor);
    floorMat.needsUpdate = true;
    this.wall.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mat = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        mat.map = makeStudioWallTexture(theme.wall);
        mat.needsUpdate = true;
      }
    });
    const gridMaterial = this.grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = theme.gridOpacity;
    this.keyLight.intensity = theme.key;
    this.hemi.intensity = theme.hemi;
    this.rimLight.intensity = theme.rim;
  }

  private currentOffset = 0;

  setCamera(view: CameraView): void {
    const preset = VIEWS[view] ?? VIEWS.front;
    this.targetPosition.set(...preset.position);
    this.targetLook.set(preset.look[0] - this.currentOffset, preset.look[1], preset.look[2]);
    this.azimuth = 0;
  }

  /** Shift the framing sideways, so an opening card does not cover the model. */
  setOffset(x: number): void {
    this.currentOffset = x;
    this.targetLook.x = -x;
  }

  setFloorVisible(visible: boolean): void {
    this.stagePlatform.visible = visible;
    this.wall.visible = visible;
    this.grid.visible = visible;
    this.contactShadow.visible = visible;
  }

  setOrbit(enabled: boolean): void {
    this.orbit = enabled;
  }

  /**
   * Scale and fade the floor contact shadow when the character jumps off the floor.
   */
  setJumpHeight(height: number): void {
    const clamped = Math.max(0, height);
    const scale = 1 + clamped * 0.75;
    this.contactShadow.scale.set(scale, scale, 1);
    const mat = this.contactShadow.material as THREE.MeshBasicMaterial;
    mat.opacity = Math.max(0.2, 0.85 * (1 - clamped * 1.5));
  }

  resize(width: number, height: number): void {
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Adjust pixel ratio during video capture so hardware/software encoders
   * do not choke on 4K/retina framebuffers, ensuring smooth 30/60 fps video export.
   */
  setRecordingMode(recording: boolean): void {
    const ratio = recording ? 1 : Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(ratio);
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth || canvas.width;
    const height = canvas.clientHeight || canvas.height;
    if (width > 0 && height > 0) {
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Ease the camera toward its target and advance an orbit, if enabled. */
  update(dt: number): void {
    this.elapsed += dt;
    const k = 1 - Math.pow(0.001, Math.min(dt, 0.1));

    if (this.orbit) {
      const radius = Math.hypot(this.targetPosition.x, this.targetPosition.z) || 3.7;
      this.azimuth += dt * 0.35;
      const y = this.targetPosition.y;
      this.targetPosition.set(Math.sin(this.azimuth) * radius, y, Math.cos(this.azimuth) * radius);
    } else {
      this.azimuth = Math.atan2(this.targetPosition.x, this.targetPosition.z);
    }

    this.camera.position.lerp(this.targetPosition, k);
    this.look.lerp(this.targetLook, k);
    this.camera.lookAt(this.look);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.renderer.dispose();
  }
}
