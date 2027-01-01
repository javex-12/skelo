import * as THREE from "three";

/** Scene presets. A look that suits the clip is worth more than a colour picker. */
export type ThemeName = "studio" | "grid" | "night" | "paper";
export type CameraView = "front" | "three-quarter" | "side" | "top" | "wide";
export type PerformanceMode = "low" | "medium" | "high";

export interface SceneOptions {
  performanceMode?: PerformanceMode;
}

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
  // Neutral dark studio with clear floor-to-wall luminance separation
  studio: {
    background: 0x0b0d11,
    floor: 0x262b34,
    wall: 0x101318,
    grid: 0x3b4352,
    gridSub: 0x2d333f,
    fog: 0x0b0d11,
    key: 2.4,
    hemi: 1.15,
    rim: 1.0,
    gridOpacity: 0.55,
  },
  grid: {
    background: 0x0a0f14,
    floor: 0x1d2a33,
    wall: 0x0c1318,
    grid: 0x2d5b68,
    gridSub: 0x1f3d47,
    fog: 0x0a0f14,
    key: 2.1,
    hemi: 1.05,
    rim: 1.1,
    gridOpacity: 0.7,
  },
  night: {
    background: 0x060709,
    floor: 0x1b1e25,
    wall: 0x090b0f,
    grid: 0x2b313e,
    gridSub: 0x20252f,
    fog: 0x060709,
    key: 1.9,
    hemi: 0.85,
    rim: 1.4,
    gridOpacity: 0.6,
  },
  // Clean seamless light studio
  paper: {
    background: 0xe6e9ee,
    floor: 0xd4d9e1,
    wall: 0xe2e5ea,
    grid: 0xb0b8c5,
    gridSub: 0xc8cfd9,
    fog: 0xe6e9ee,
    key: 2.3,
    hemi: 1.35,
    rim: 0.5,
    gridOpacity: 0.5,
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
function makeStudioFloorTexture(floorColorHex: number, lowQuality = false): THREE.Texture {
  const size = lowQuality ? 256 : 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new THREE.Texture();

  // Solid matte architectural floor tile with clean subtle seam lines
  const color = new THREE.Color(floorColorHex);
  const r = Math.round(color.r * 255);
  const g = Math.round(color.g * 255);
  const b = Math.round(color.b * 255);
  ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
  ctx.fillRect(0, 0, size, size);

  if (!lowQuality) {
    // Very subtle matte surface variation so the plane reads as solid material
    const imgData = ctx.getImageData(0, 0, size, size);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const noise = (Math.random() - 0.5) * 6;
      data[i] = Math.min(255, Math.max(0, data[i] + noise));
      data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + noise));
      data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + noise));
    }
    ctx.putImageData(imgData, 0, 0);
  }

  // Subtle tile border for strong spatial/depth perception
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  ctx.strokeStyle = luma > 140 ? "rgba(0, 0, 0, 0.09)" : "rgba(255, 255, 255, 0.07)";
  ctx.lineWidth = Math.max(1, size / 256);
  ctx.strokeRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16);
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
function makeStudioWallTexture(wallColorHex: number, lowQuality = false): THREE.Texture {
  const width = lowQuality ? 256 : 1024;
  const height = lowQuality ? 128 : 512;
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

  if (!lowQuality) {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const noise = (Math.random() - 0.5) * 8;
      data[i] = Math.min(255, Math.max(0, data[i] + noise));
      data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + noise));
      data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + noise));
    }
    ctx.putImageData(imgData, 0, 0);
  }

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
  private readonly footShadowL: THREE.Mesh;
  private readonly footShadowR: THREE.Mesh;
  private readonly grid: THREE.GridHelper;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly wallLight: THREE.SpotLight;
  private readonly theme: Theme;
  private currentThemeName: ThemeName = "studio";
  private perfMode: PerformanceMode;
  private recordingMode = false;
  private readonly floorTexCache = new Map<string, THREE.Texture>();
  private readonly wallTexCache = new Map<string, THREE.Texture>();

  private readonly targetPosition = new THREE.Vector3();
  private readonly targetLook = new THREE.Vector3();
  private readonly look = new THREE.Vector3(0, 0.95, 0);
  private azimuth = 0;
  private orbit = false;
  private elapsed = 0;

  constructor(canvas: HTMLCanvasElement, options: SceneOptions = {}) {
    this.perfMode = options.performanceMode ?? "medium";
    const isLow = this.perfMode === "low";
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isLow,
      powerPreference: isLow ? "low-power" : "high-performance",
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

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
    this.wallLight = new THREE.SpotLight(0x5a729e, 1.8, 16, Math.PI / 3, 0.7, 1);
    this.wallLight.position.set(0, 4.2, 0.5);
    this.wallLight.target.position.set(0, 2.0, -4.2);
    this.scene.add(this.wallLight);
    this.scene.add(this.wallLight.target);

    // Solid, wide matte architectural studio floor (clear ground plane, zero floating)
    const stagePlatform = new THREE.Group();
    const platformGeo = new THREE.BoxGeometry(16, 0.24, 16);
    const platformMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.getFloorTexture(this.currentThemeName, isLow),
      roughnessMap: isLow ? null : makeFloorRoughnessTexture(),
      roughness: 0.78,
      metalness: 0.04,
    });
    const platformMesh = new THREE.Mesh(platformGeo, platformMat);
    platformMesh.position.set(0, -0.12, 0);
    platformMesh.receiveShadow = true;
    stagePlatform.add(platformMesh);

    // Subtle crisp horizon plinth line so the floor plane reads solidly against the backdrop
    const trimGeo = new THREE.BoxGeometry(16.02, 0.012, 16.02);
    const trimMat = new THREE.MeshBasicMaterial({
      color: 0x3f4654,
      transparent: true,
      opacity: 0.5,
    });
    const trimMesh = new THREE.Mesh(trimGeo, trimMat);
    trimMesh.position.set(0, -0.006, 0);
    stagePlatform.add(trimMesh);

    this.stagePlatform = stagePlatform;
    this.floor = platformMesh;
    this.scene.add(stagePlatform);

    // Seamless solid backdrop wall flush with the back of the floor slab
    const wallGroup = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.getWallTexture(this.currentThemeName, isLow),
      roughness: 0.92,
      metalness: 0.0,
    });
    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(24, 14), wallMat);
    backWall.position.set(0, 6.8, -7.8);
    backWall.receiveShadow = true;
    wallGroup.add(backWall);

    this.wall = wallGroup;
    this.scene.add(this.wall);

    // Grounded contact shadows (work in Low mode with zero shadowMap cost):
    // one broad body AO disc + two tight per-foot contact shadows.
    const radialTex = makeRadialShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1.15, 1.15);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: radialTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.rotation.x = -Math.PI / 2;
    this.contactShadow.position.set(0, 0.002, 0);
    this.scene.add(this.contactShadow);

    const footGeo = new THREE.PlaneGeometry(0.42, 0.42);
    const footMatL = new THREE.MeshBasicMaterial({
      map: radialTex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const footMatR = footMatL.clone();
    this.footShadowL = new THREE.Mesh(footGeo, footMatL);
    this.footShadowL.rotation.x = -Math.PI / 2;
    this.footShadowL.position.set(0.11, 0.004, 0);
    this.scene.add(this.footShadowL);

    this.footShadowR = new THREE.Mesh(footGeo, footMatR);
    this.footShadowR.rotation.x = -Math.PI / 2;
    this.footShadowR.position.set(-0.11, 0.004, 0);
    this.scene.add(this.footShadowR);

    this.grid = new THREE.GridHelper(16, 16, this.theme.grid, this.theme.gridSub);
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = this.theme.gridOpacity;
    this.grid.position.y = 0.001;
    this.scene.add(this.grid);

    this.applyPerformanceSettings();
  }

  private getFloorTexture(name: ThemeName, lowQuality: boolean): THREE.Texture {
    const key = `${name}:${lowQuality ? "low" : "hi"}`;
    const cached = this.floorTexCache.get(key);
    if (cached) return cached;
    const tex = makeStudioFloorTexture((THEMES[name] ?? THEMES.studio).floor, lowQuality);
    this.floorTexCache.set(key, tex);
    return tex;
  }

  private getWallTexture(name: ThemeName, lowQuality: boolean): THREE.Texture {
    const key = `${name}:${lowQuality ? "low" : "hi"}`;
    const cached = this.wallTexCache.get(key);
    if (cached) return cached;
    const tex = makeStudioWallTexture((THEMES[name] ?? THEMES.studio).wall, lowQuality);
    this.wallTexCache.set(key, tex);
    return tex;
  }

  private targetPixelRatio(): number {
    if (this.recordingMode || this.perfMode === "low") return 1;
    const maxDpr = this.perfMode === "medium" ? 1.5 : 2;
    return Math.min(window.devicePixelRatio || 1, maxDpr);
  }

  private applyPerformanceSettings(): void {
    const isLow = this.perfMode === "low";
    const isHigh = this.perfMode === "high";

    this.renderer.setPixelRatio(this.targetPixelRatio());
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth || canvas.width;
    const height = canvas.clientHeight || canvas.height;
    if (width > 0 && height > 0) {
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }

    this.renderer.shadowMap.enabled = !isLow;
    this.renderer.shadowMap.type = isHigh ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.keyLight.castShadow = !isLow;
    const shadowSize = isHigh ? 1024 : 512;
    if (this.keyLight.shadow.mapSize.width !== shadowSize) {
      this.keyLight.shadow.mapSize.set(shadowSize, shadowSize);
      this.keyLight.shadow.map?.dispose();
      this.keyLight.shadow.map = null;
    }

    this.wallLight.visible = !isLow;
    this.rimLight.intensity = isLow ? THEMES[this.currentThemeName].rim * 0.75 : THEMES[this.currentThemeName].rim;

    const floorMat = this.floor.material as THREE.MeshStandardMaterial;
    floorMat.map = this.getFloorTexture(this.currentThemeName, isLow);
    floorMat.needsUpdate = true;

    this.wall.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mat = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        mat.map = this.getWallTexture(this.currentThemeName, isLow);
        mat.needsUpdate = true;
      }
    });
  }

  get performanceMode(): PerformanceMode {
    return this.perfMode;
  }

  setPerformanceMode(mode: PerformanceMode): void {
    if (this.perfMode === mode) return;
    this.perfMode = mode;
    this.applyPerformanceSettings();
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
    this.currentThemeName = name in THEMES ? name : "studio";
    const theme = THEMES[this.currentThemeName];
    const isLow = this.perfMode === "low";
    (this.scene.background as THREE.Color).setHex(theme.background);
    (this.scene.fog as THREE.Fog).color.setHex(theme.fog);
    const floorMat = this.floor.material as THREE.MeshStandardMaterial;
    floorMat.map = this.getFloorTexture(this.currentThemeName, isLow);
    floorMat.needsUpdate = true;
    this.wall.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mat = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        mat.map = this.getWallTexture(this.currentThemeName, isLow);
        mat.needsUpdate = true;
      }
    });
    const gridMaterial = this.grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = theme.gridOpacity;
    this.keyLight.intensity = theme.key;
    this.hemi.intensity = theme.hemi;
    this.rimLight.intensity = isLow ? theme.rim * 0.75 : theme.rim;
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
    this.footShadowL.visible = visible;
    this.footShadowR.visible = visible;
  }

  setOrbit(enabled: boolean): void {
    this.orbit = enabled;
  }

  /**
   * Scale and fade the floor contact shadow when the character jumps off the floor.
   */
  setJumpHeight(height: number): void {
    const clamped = Math.max(0, height);
    const scale = 1 + clamped * 0.65;
    this.contactShadow.scale.set(scale, scale, 1);
    const mat = this.contactShadow.material as THREE.MeshBasicMaterial;
    mat.opacity = Math.max(0.15, 0.55 * (1 - clamped * 1.4));
  }

  /**
   * Anchor tight per-foot contact shadows directly underneath each foot on the
   * floor plane, shrinking/fading as a foot lifts off the ground.
   */
  setFootShadows(left: THREE.Vector3 | null, right: THREE.Vector3 | null): void {
    const place = (mesh: THREE.Mesh, pos: THREE.Vector3 | null) => {
      if (!pos) {
        mesh.visible = false;
        return;
      }
      mesh.visible = this.stagePlatform.visible;
      mesh.position.set(pos.x, 0.004, pos.z);
      const lift = Math.max(0, pos.y - 0.07);
      const s = 1 + lift * 0.9;
      mesh.scale.set(s, s * 1.15, 1);
      const mat = mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = Math.max(0.12, 0.9 * (1 - lift * 2.2));
    };
    place(this.footShadowL, left);
    place(this.footShadowR, right);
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
    this.recordingMode = recording;
    this.renderer.setPixelRatio(this.targetPixelRatio());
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
    this.floorTexCache.forEach((tex) => tex.dispose());
    this.floorTexCache.clear();
    this.wallTexCache.forEach((tex) => tex.dispose());
    this.wallTexCache.clear();
    this.renderer.dispose();
  }
}
