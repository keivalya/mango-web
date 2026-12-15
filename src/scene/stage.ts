// The live product scene. Everything shown is a pure function of scroll progress plus the
// visitor's own inspection (pointer, drag, click), so any frame can be reproduced exactly. The one
// exception is the opening frame, which shows robot after robot at work, each from its own request,
// until the visitor scrolls; then Doodle takes the stage for the story. It renders only while
// something changes.

import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NeutralToneMapping,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  RingGeometry,
  Scene,
  ShadowMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type MeshPhysicalMaterial,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { buildDoodle, type PartKey } from "./doodle";
import { sampleSurface, silhouette, type FleetEntry, type OpeningView, type Surface } from "./fleet";
import { Replay } from "./kinematics";
import { createOpening } from "./opening";
import { ContactShadow, OVERLAY } from "./shadow";
import { studioEnvironment } from "./studio";
import { storyAt, type CameraKey } from "../story";

const { damp, clamp, degToRad, lerp } = MathUtils;

export type Label = { id: string; x: number; y: number };
export type Readout = { time: number; corner: { index: number; x: number; y: number; error: number } | null; closure: number; opened: number };

export type StageOptions = {
  canvas: HTMLCanvasElement;
  url: string;
  reducedMotion: boolean;
  onProgress: (fraction: number) => void;
  onFirstFrame: () => void;
  onFrame: (labels: Label[], readout: Readout) => void;
  /** The other robots of the opening frame, in order, and the folder their models are in. */
  fleet?: { base: string; robots: FleetEntry[] };
  /** The end of the request typed in the opening frame, and how many of its characters show. */
  onHero?: (word: string, chars: number) => void;
  /** Keep Doodle in the opening frame, for captures and interaction checks. */
  holdHero?: boolean;
};

export type Stage = {
  setProgress: (p: number) => void;
  /** Render the rest composition for progress p at a fixed size; returns WebP and label positions. */
  still: (width: number, height: number, p: number) => { image: string; labels: Label[]; readout: Readout };
  dispose: () => void;
};

/** Long-lens framing. Landscape keeps the vertical field; portrait keeps the horizontal one. */
export const FRAMING = { vfov: 15.5, hfovPortrait: 13.5, shiftLandscape: 0.3, shiftPortrait: 0 };

export async function createStage(opts: StageOptions): Promise<Stage> {
  const { canvas } = opts;

  // --- Load the CAD first, with real progress. ---------------------------------------------------
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync(opts.url, (e) => {
    if (e.total) opts.onProgress(e.loaded / e.total);
  });
  opts.onProgress(1);

  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.localClippingEnabled = true;
  const maxDpr = Math.min(window.devicePixelRatio || 1, 2);
  let dpr = Math.min(maxDpr, 1.75);

  const scene = new Scene();
  scene.environment = studioEnvironment(renderer);
  scene.environmentIntensity = 0.75;

  const camera = new PerspectiveCamera(FRAMING.vfov, 1, 0.5, 60);
  camera.layers.enable(OVERLAY);

  // Soft rectangular key from the upper left, a quiet fill and a thin rim.
  const key = new DirectionalLight(new Color("#fff7ec"), 2.8);
  key.position.set(1.4, 5.2, -3.6);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 5;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.004;
  const sc = key.shadow.camera;
  sc.left = -1.8; sc.right = 1.8; sc.top = 1.8; sc.bottom = -1.8; sc.near = 1; sc.far = 12;
  const rim = new DirectionalLight(new Color("#fff2e0"), 0.9);
  rim.position.set(0.8, 2.6, 4.4);
  const sky = new HemisphereLight(new Color("#ffffff"), new Color("#d9d2c2"), 0.18);
  scene.add(key, key.target, rim, sky);

  // Ground: shadows only, so the page's porcelain shows through without a seam.
  const ground = new Mesh(new PlaneGeometry(14, 14).rotateX(-Math.PI / 2), new ShadowMaterial({ color: new Color("#4a3c22"), opacity: 0.16 }));
  ground.receiveShadow = true;
  scene.add(ground);
  const contact = new ContactShadow(4.2, 0.95, 512, 0.7);
  contact.group.position.y = 0.0005;
  scene.add(contact.group);

  // --- The robot. ----------------------------------------------------------------------------------
  const doodle = buildDoodle(gltf);
  scene.add(doodle.cad);
  const replay = new Replay(doodle.motion, doodle.params);
  const sweep = new Plane(new Vector3(0, -1, 0), 10);
  for (const m of doodle.materials.all) {
    m.clippingPlanes = [sweep];
    (m as MeshPhysicalMaterial).side = DoubleSide;
  }
  const parts = doodle.parts;
  const meshes = [...parts.values()].map((p) => p.mesh);
  for (const m of meshes) m.geometry.computeBoundingBox();
  const box = new Box3();

  // Construction: centre lines and the measured dimensions, in the CAD frame.
  const construction = new Group();
  doodle.body.add(construction);
  const ink = new LineBasicMaterial({ color: 0x191a18, transparent: true, opacity: 0, depthWrite: false });
  const fine = new LineDashedMaterial({ color: 0x191a18, transparent: true, opacity: 0, dashSize: 4, gapSize: 2.2, depthWrite: false });
  const segs = (points: number[], material: Material, dashed = false) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
    const l = new LineSegments(g, material);
    if (dashed) l.computeLineDistances();
    l.renderOrder = 3;
    construction.add(l);
    return l;
  };
  const tick = (x: number, y: number, z: number, axis: "x" | "z") => {
    const t = 2.2;
    return axis === "z" ? [x - t, y, z - t, x + t, y, z + t] : [x - t, y - t, z, x + t, y + t, z];
  };
  const axle = doodle.params.wheel_diameter / 2;
  const track = doodle.params.track / 2;
  // Footprint 100 × 84 mm on the ground, the 92 mm track in front, the 40 mm wheel at the side.
  segs([-50, -42, 0, 50, -42, 0, 50, -42, 0, 50, 42, 0, 50, 42, 0, -50, 42, 0, -50, 42, 0, -50, -42, 0], fine, true);
  segs([
    -track, 0, 0, -track, 64, 0, track, 0, 0, track, 64, 0,
    -track, 58, 0, track, 58, 0,
    ...tick(-track, 58, 0, "x"), ...tick(track, 58, 0, "x"),
    -64, 0, 0, -64, 0, 2 * axle,
    -68, 0, 0, -54, 0, 0, -68, 0, 2 * axle, -54, 0, 2 * axle,
    ...tick(-64, 0, 0, "z"), ...tick(-64, 0, 2 * axle, "z"),
  ], ink);
  segs([-track - 12, 0, axle, track + 12, 0, axle, 0, 0, -2, 0, 0, 118], fine, true);
  const anchors: { id: string; parent: Object3D; at: Vector3 }[] = [
    { id: "track", parent: construction, at: new Vector3(0, 58, 0) },
    { id: "wheel", parent: construction, at: new Vector3(-64, 0, 2 * axle) },
    { id: "footprint", parent: construction, at: new Vector3(50, 42, 0) },
  ];
  const partAnchor = (id: string, key: PartKey, at: [number, number, number]) => anchors.push({ id, parent: parts.get(key)!.spinner, at: new Vector3(...at) });
  partAnchor("marker", "marker", [0, 0, 92]);
  partAnchor("wheel-part", "left_wheel", [-50, 0, 20 - 3]); // wheel spinner coordinates are centred on the axle
  partAnchor("motor", "right_motor", [34, 0, 9]);
  partAnchor("controller", "controller", [20, 24, 36.5]);
  partAnchor("battery", "battery", [-24, -24, 40.5]);
  partAnchor("deck", "deck", [-36, -38, 28.5]);
  partAnchor("print", "deck", [39, 42, 25]);

  // Motion: a sheet of paper, the requested square (dashed) and the simulated path (solid).
  const motion = new Group();
  motion.visible = false;
  doodle.cad.add(motion);
  const paper = new Mesh(new PlaneGeometry(190, 190), new MeshBasicMaterial({ color: new Color("#ffffff"), transparent: true, opacity: 0, toneMapped: false, depthWrite: false }));
  paper.position.set(-25, 25, 0.06);
  motion.add(paper);
  const target = doodle.motion.target.path;
  const requested = new Line(
    new BufferGeometry().setFromPoints(target.map(([x, y]) => new Vector3(x, y, 0.2))),
    new LineDashedMaterial({ color: 0x191a18, dashSize: 2.6, gapSize: 2, transparent: true, opacity: 0, depthWrite: false }),
  );
  requested.computeLineDistances();
  requested.renderOrder = 6;
  (requested.material as LineDashedMaterial).depthTest = false;
  motion.add(requested);
  // The simulated path as a fine ribbon, drawn up to the current time.
  const path = replay.samples(1 / 120);
  const ribbon = (() => {
    const n = path.length / 2, w = 0.7;
    const pos = new Float32Array(n * 2 * 3);
    for (let i = 0; i < n; i++) {
      const j = Math.min(n - 1, i + 1), k = Math.max(0, i - 1);
      let dx = path[j * 2] - path[k * 2], dy = path[j * 2 + 1] - path[k * 2 + 1];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      pos.set([path[i * 2] - dy * w, path[i * 2 + 1] + dx * w, 0.3, path[i * 2] + dy * w, path[i * 2 + 1] - dx * w, 0.3], i * 6);
    }
    const index: number[] = [];
    for (let i = 0; i + 1 < n; i++) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(pos, 3));
    g.setIndex(index);
    const m = new Mesh(g, new MeshBasicMaterial({ color: new Color("#e58600"), transparent: true, opacity: 0, toneMapped: false, depthWrite: false, side: DoubleSide }));
    m.renderOrder = 7;
    (m.material as MeshBasicMaterial).depthTest = false;
    return m;
  })();
  motion.add(ribbon);
  // The pen's position, as Studio marks it during playback.
  const pen = new Mesh(new RingGeometry(1.6, 2.6, 32), new MeshBasicMaterial({ color: new Color("#e58600"), transparent: true, opacity: 0, toneMapped: false, depthTest: false, depthWrite: false }));
  const penCore = new Mesh(new CircleGeometry(1.6, 32), new MeshBasicMaterial({ color: new Color("#ffffff"), transparent: true, opacity: 0, toneMapped: false, depthTest: false, depthWrite: false }));
  pen.renderOrder = 8; penCore.renderOrder = 8;
  pen.position.z = penCore.position.z = 0.4;
  motion.add(pen, penCore);

  // Parts layout: the 100 × 100 mm print bed under the deck.
  const bed = new LineSegments(
    new BufferGeometry().setFromPoints([[-50, -46], [50, -46], [50, -46], [50, 54], [50, 54], [-50, 54], [-50, 54], [-50, -46]].map(([x, y]) => new Vector3(x, y, 0.2))),
    new LineBasicMaterial({ color: 0x191a18, transparent: true, opacity: 0, depthWrite: false }),
  );
  bed.renderOrder = 3;
  doodle.cad.add(bed);
  anchors.push({ id: "bed", parent: doodle.cad, at: new Vector3(-50, -46, 0) });

  // --- Doodle at work in the opening frame. ----------------------------------------------------------
  // It steers a gentle wave while the floor slides back beneath it, its line trailing away behind,
  // the wheels turning at the speeds that wave needs.
  const DRAW = { speed: 60, sway: 0.42, rate: 1.9, length: 3.4 }; // mm/s, rad, rad/s, seconds of line
  const draw = { t: DRAW.length, on: 0, left: 0, right: 0 }; // a line already behind it on arrival
  const TRAIL = 150;
  const trailPos = new Float32Array(TRAIL * 2 * 3), trailCol = new Float32Array(TRAIL * 2 * 4);
  const trailGeometry = new BufferGeometry();
  trailGeometry.setAttribute("position", new BufferAttribute(trailPos, 3));
  trailGeometry.setAttribute("color", new BufferAttribute(trailCol, 4));
  trailGeometry.setIndex([...Array(TRAIL - 1).keys()].flatMap((i) => [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2]));
  const trail = new Mesh(trailGeometry, new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, toneMapped: false, side: DoubleSide }));
  trail.layers.set(OVERLAY);
  trail.renderOrder = 3;
  trail.frustumCulled = false;
  trail.visible = false;
  doodle.cad.add(trail);
  const steer = (t: number) => DRAW.sway * Math.sin(t * DRAW.rate);
  const TURN = Math.PI * 2;

  /** Advances Doodle's drawing; true while it moves. */
  function drawing(dt: number): boolean {
    const turn = hero.doodleTurn;
    if (turn === "frozen") return false;
    const want = turn === "acting" && s.p <= 0.004 && s.userTarget < 0.5 && s.userExplode < 0.01 ? 1 : 0;
    draw.on = damp(draw.on, want, want ? 2.4 : 4, dt);
    if (Math.abs(draw.on - want) < 1e-3) draw.on = want;
    if (draw.on > 0 && want) {
      const step = dt * draw.on;
      draw.t += step;
      const w = DRAW.sway * DRAW.rate * Math.cos(draw.t * DRAW.rate);
      draw.left += ((DRAW.speed - w * track) / axle) * step;
      draw.right += ((DRAW.speed + w * track) / axle) * step;
    } else {
      // The wheels roll on to a whole turn, so the story finds them exactly as it left them.
      for (const side of ["left", "right"] as const) {
        const whole = Math.ceil(draw[side] / TURN - 0.02) * TURN;
        draw[side] = Math.abs(draw[side] - whole) < 1e-3 ? 0 : damp(draw[side], whole, 5, dt);
        if (draw[side] === 0 || Math.abs(draw[side] - whole) < 1e-3) draw[side] = 0;
      }
    }
    return want === 1 || draw.on > 0 || draw.left !== 0 || draw.right !== 0;
  }

  /** Doodle's heading, wheels and line for the drawing now, over the story's pose. */
  function drawPose() {
    doodle.body.rotation.z += steer(draw.t) * draw.on;
    parts.get("left_wheel")!.spinner.rotation.x -= draw.left;
    parts.get("right_wheel")!.spinner.rotation.x -= draw.right;
    const fade = draw.on * hero.doodle;
    trail.visible = fade > 0.003;
    if (!trail.visible) return;
    (trail.material as MeshBasicMaterial).opacity = 0.88 * fade;
    // Each point of the line was laid under the marker tip (the origin) and has since slid back with
    // the floor by the distance Doodle has driven.
    const dt = DRAW.length / (TRAIL - 1), half = 0.9;
    let x = 0, y = 0;
    for (let k = 0; k < TRAIL; k++) {
      const tau = draw.t - k * dt;
      if (k > 0) {
        const h = steer(tau + dt / 2);
        x += Math.sin(h) * DRAW.speed * dt;
        y -= Math.cos(h) * DRAW.speed * dt;
      }
      const h = steer(tau);
      const nx = Math.cos(h), ny = Math.sin(h); // across the line
      trailPos.set([x - nx * half, y - ny * half, 0.3, x + nx * half, y + ny * half, 0.3], k * 6);
      const a = tau < 0 ? 0 : 1 - MathUtils.smoothstep(k / (TRAIL - 1), 0.45, 1);
      trailCol.set([0.012, 0.013, 0.015, a, 0.012, 0.013, 0.015, a], k * 8);
    }
    trailGeometry.attributes.position.needsUpdate = true;
    trailGeometry.attributes.color.needsUpdate = true;
  }

  // --- The opening frame: robot after robot, each from its own request. ----------------------------
  // Doodle comes first and last. Each robot does its job on the spot, then goes to vapour and settles
  // into the next while the request is erased and the next typed. Scrolling brings Doodle back.
  let view: OpeningView | null = null;
  function openingView(): OpeningView {
    if (view) return view;
    // Doodle assembled, in its own CAD frame, as the camera sees it before any scrolling. Each part is
    // measured in its holder, which sits at the CAD origin when assembled, wherever the story has it.
    const { azimuth, elevation } = storyAt(0).camera;
    doodle.cad.updateMatrixWorld(true);
    const parts: [BufferGeometry, Matrix4][] = [...doodle.parts.values()].map((part) => [part.mesh.geometry, new Matrix4().copy(part.holder.matrixWorld).invert().multiply(part.mesh.matrixWorld)]);
    view = { azimuth, elevation, doodle: silhouette(parts, azimuth, elevation) };
    return view;
  }
  let doodleSurface: Surface | null = null;
  const hero = createOpening({
    scene, renderer, camera, loader,
    doodle: {
      root: doodle.cad,
      meshes,
      // Each part carries its own samples, so the cloud leaves Doodle as it stands.
      surface: () => (doodleSurface ??= sampleSurface(meshes.map((m, k) => ({ geometry: m.geometry, color: (m.material as MeshPhysicalMaterial).color, owner: () => k })), meshes, 0.12)),
    },
    view: openingView,
    fleet: opts.fleet,
    cycling: !opts.holdHero && !opts.reducedMotion,
    invalidate: () => invalidate(),
  });

  // --- State. --------------------------------------------------------------------------------------
  const s = {
    p: 0,
    aimX: 0, aimY: 0, lookX: 0, lookY: 0,
    orbitAz: 0, orbitEl: 0, velAz: 0, velEl: 0, dragging: false, releasedAt: -1e9,
    userExplode: 0, userTarget: 0, userAt: 0,
    explode: 0,
    shadowDirty: true,
    pointer: null as Vector2 | null, // the cursor over the page, for the robots that watch it
  };

  // --- Input. --------------------------------------------------------------------------------------
  const ray = new Raycaster();
  const ndc = new Vector2();
  function hit(x: number, y: number): boolean {
    const r = canvas.getBoundingClientRect();
    ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    // Each part's box is enough to tell whether the pointer is on the robot, and far cheaper
    // than testing seventy thousand triangles on every move.
    for (const m of hero.shown()) {
      box.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld);
      if (ray.ray.intersectsBox(box)) return true;
    }
    return false;
  }
  const toggle = () => {
    // Every robot opens into its parts; the others open themselves.
    if (hero.click()) return;
    s.userTarget = s.userTarget > 0.5 ? 0 : 1;
    s.userAt = s.p;
    invalidate();
  };

  let down: { x: number; y: number; t: number; id: number; type: string; last: number; lx: number; ly: number } | null = null;

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch" || opts.reducedMotion) return;
    s.aimX = clamp((e.clientX / window.innerWidth) * 2 - 1, -1, 1);
    s.aimY = clamp((e.clientY / window.innerHeight) * 2 - 1, -1, 1);
    const r = canvas.getBoundingClientRect();
    (s.pointer ??= new Vector2()).set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    if (!down) canvas.classList.toggle("over", hit(e.clientX, e.clientY));
    invalidate();
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  const onLeave = () => { s.pointer = null; invalidate(); };
  document.documentElement.addEventListener("pointerleave", onLeave);

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" && s.userTarget < 0.5 && !hero.busy && !hit(e.clientX, e.clientY)) return;
    const now = performance.now();
    down = { x: e.clientX, y: e.clientY, t: now, id: e.pointerId, type: e.pointerType, last: now, lx: e.clientX, ly: e.clientY };
    if (e.pointerType !== "touch") canvas.setPointerCapture(e.pointerId);
  });
  const soft = (v: number, limit: number) => clamp(v, -limit, limit);
  canvas.addEventListener("pointermove", (e) => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (!s.dragging && Math.hypot(dx, dy) > 6) {
      // On touch, only a mostly horizontal drag inspects; a vertical one stays a scroll.
      if (down.type === "touch" && Math.abs(dy) > Math.abs(dx)) { down = null; return; }
      s.dragging = true;
      canvas.classList.add("dragging");
    }
    if (!s.dragging) return;
    const now = performance.now(), dt = Math.max(8, now - down.last) / 1000;
    const mx = ((e.clientX - down.lx) / canvas.clientWidth) * 220; // degrees across the canvas
    const my = down.type === "touch" ? 0 : ((e.clientY - down.ly) / canvas.clientHeight) * 120;
    s.orbitAz = soft(s.orbitAz - mx, 75);
    s.orbitEl = clamp(s.orbitEl + my, -14, 34);
    s.velAz = -mx / dt;
    s.velEl = my / dt;
    down.last = now; down.lx = e.clientX; down.ly = e.clientY;
    invalidate();
  });
  const end = (e: PointerEvent) => {
    if (!down || e.pointerId !== down.id) return;
    const tap = !s.dragging && performance.now() - down.t < 450;
    if (s.dragging) { s.releasedAt = performance.now(); canvas.classList.remove("dragging"); }
    s.dragging = false;
    // A tap on the robot opens it; once open, a tap anywhere on the scene closes it.
    if (tap && e.type === "pointerup" && (s.userTarget > 0.5 || hero.busy || hit(e.clientX, e.clientY))) toggle();
    down = null;
    invalidate();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    toggle();
  });

  // --- Applying a state. ---------------------------------------------------------------------------
  const tmpV = new Vector3();
  const assembled = new Quaternion();
  // Parts leave in a considered order: marker, electronics, wheels, motors, glide.
  const ORDER: Record<PartKey, number> = { deck: 0, marker: 0, controller: 0.12, battery: 0.16, left_wheel: 0.24, right_wheel: 0.24, left_motor: 0.36, right_motor: 0.36, skid: 0.44 };

  function pose(time: number, explode: number, layout: number, reach: number) {
    const q = replay.at(time);
    // The body follows the replayed drive centre. The square closes on the start pose, so the
    // layout that follows begins from exactly where the robot was first assembled.
    doodle.body.position.set(q.x, q.y, 0);
    doodle.body.rotation.set(0, 0, q.heading);
    for (const part of parts.values()) {
      const f = MathUtils.smootherstep(explode * 1.44 - ORDER[part.key], 0, 1);
      const l = MathUtils.smootherstep(layout * 1.5 - ORDER[part.key], 0, 1);
      tmpV.copy(part.explode).multiplyScalar(f * reach);
      part.holder.position.lerpVectors(tmpV, part.layout.position, l);
      part.holder.quaternion.slerpQuaternions(assembled, part.layout.rotation, l);
      if (part.key === "left_wheel") part.spinner.rotation.x = -q.left;
      if (part.key === "right_wheel") part.spinner.rotation.x = -q.right;
    }
    for (const t of doodle.ties) t.visible = layout < 0.02;
  }

  function aimCamera(k: CameraKey, explode: number, layout: number, paths: number) {
    const az = degToRad(k.azimuth + s.orbitAz + s.lookX * 2.4);
    const el = degToRad(clamp(k.elevation + s.orbitEl - s.lookY * 1.4, 4, 80));
    // Portrait screens get their own framing: room for the open assembly, the whole square the
    // robot drives (its body overhangs each corner) and the parts layout.
    const portrait = width / height < 0.9;
    const d = k.distance * (portrait ? 1 + 0.16 * explode + 0.24 * paths * (1 - layout) + 0.1 * layout : 1);
    if (portrait) k = { ...k, tx: k.tx * (1 - layout) };
    // The robot's front faces world −Z.
    camera.position.set(k.tx + Math.sin(az) * Math.cos(el) * d, k.ty + Math.sin(el) * d, k.tz - Math.cos(az) * Math.cos(el) * d);
    camera.lookAt(k.tx, k.ty, k.tz);
  }

  let width = 1, height = 1;
  function project(): Label[] {
    const out: Label[] = [];
    for (const a of anchors) {
      tmpV.copy(a.at);
      a.parent.localToWorld(tmpV);
      tmpV.project(camera);
      out.push({ id: a.id, x: (tmpV.x * 0.5 + 0.5) * width, y: (-tmpV.y * 0.5 + 0.5) * height });
    }
    return out;
  }

  let readout: Readout = { time: 0, corner: null, closure: 0, opened: 0 };
  const closure = (() => { const e = replay.at(replay.duration); return Math.hypot(e.x, e.y); })();
  let posed = "";
  function apply(p: number, whole = false) {
    const st = storyAt(p);
    const user = s.userExplode * (1 - st.layout);
    s.explode = Math.max(st.explode, user);
    // Opened by hand, the assembly stays compact so it never reaches the headline.
    const reach = st.explode >= user ? 1 : 0.58;
    pose(st.motionTime, s.explode, st.layout, reach);
    if (!whole) drawPose();
    doodle.cad.updateMatrixWorld(true);
    aimCamera(st.camera, s.explode, st.layout, st.paths);

    // Construction lines, then edges, then the solid rising from the ground like a print.
    const storyCut = st.solid >= 0.999 ? 10 : lerp(-0.02, 1.0, st.solid);
    sweep.constant = storyCut;
    doodle.edgeMaterial.opacity = 0.85 * st.edges;
    ink.opacity = 0.7 * st.construction;
    fine.opacity = 0.42 * st.construction;
    construction.visible = st.construction > 0.003;
    for (const part of parts.values()) part.edges.visible = st.edges > 0.003;

    motion.visible = st.paths > 0.003;
    (paper.material as MeshBasicMaterial).opacity = 0.7 * st.paths;
    (requested.material as LineDashedMaterial).opacity = 0.9 * st.paths;
    (ribbon.material as MeshBasicMaterial).opacity = st.paths;
    const tip = replay.at(st.motionTime);
    pen.position.x = penCore.position.x = tip.x;
    pen.position.y = penCore.position.y = tip.y;
    (pen.material as MeshBasicMaterial).opacity = st.paths;
    (penCore.material as MeshBasicMaterial).opacity = st.paths;
    const drawn = Math.round((st.motionTime / replay.duration) * (path.length / 2 - 1));
    ribbon.geometry.setDrawRange(0, Math.max(0, drawn) * 6);
    (bed.material as LineBasicMaterial).opacity = 0.5 * st.layout;
    bed.visible = st.layout > 0.003;

    // Readout: the latest corner the marker has passed, as Studio reports it.
    let corner: Readout["corner"] = null;
    replay.corners.forEach((c, i) => {
      if (i > 0 && st.motionTime >= c.t - 1e-6) corner = { index: i + 1, x: c.x, y: c.y, error: c.error };
    });
    readout = { time: st.motionTime, corner, closure, opened: user };
    // In the cloud between two robots there is nothing to cast a shadow.
    const solid = st.solid ** 2 * (whole ? 1 : hero.visible);
    contact.setOpacity(0.7 * solid);
    (ground.material as ShadowMaterial).opacity = 0.16 * solid;
    // Shadows follow the robot, not the camera: redraw them only when the robot moves.
    const key = `${p}|${s.userExplode}|${hero.index}|${hero.visible.toFixed(3)}`;
    if (key !== posed) { posed = key; s.shadowDirty = true; }
  }

  // --- Loop. ---------------------------------------------------------------------------------------
  let running = false, first = true, last = 0, visible = !document.hidden;
  let slow = 0, sampled = 0;

  function invalidate() {
    if (running || !visible) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(loop);
  }

  function step(dt: number): boolean {
    let moving = false;
    const near = (a: number, b: number, e = 1e-3) => Math.abs(a - b) < e;
    s.lookX = damp(s.lookX, s.aimX, 3.2, dt);
    s.lookY = damp(s.lookY, s.aimY, 3.2, dt);
    if (!near(s.lookX, s.aimX) || !near(s.lookY, s.aimY)) moving = true;
    else { s.lookX = s.aimX; s.lookY = s.aimY; }

    if (s.dragging) moving = true;
    else {
      const since = performance.now() - s.releasedAt;
      if (since < 900) {
        // Inertia after release, a moment to look, then a graceful return.
        s.orbitAz = soft(s.orbitAz + s.velAz * dt, 75);
        s.orbitEl = clamp(s.orbitEl + s.velEl * dt, -14, 34);
        s.velAz *= Math.exp(-dt * 4.5);
        s.velEl *= Math.exp(-dt * 4.5);
        moving = true;
      } else if (since < 2600) moving = true;
      else {
        s.orbitAz = damp(s.orbitAz, 0, 2.4, dt);
        s.orbitEl = damp(s.orbitEl, 0, 2.4, dt);
        if (!near(s.orbitAz, 0, 0.02) || !near(s.orbitEl, 0, 0.02)) moving = true;
        else { s.orbitAz = 0; s.orbitEl = 0; }
      }
    }

    // A click opens the assembly; scrolling on to another moment closes it again.
    if (Math.abs(s.p - s.userAt) > 0.04) s.userTarget = 0;
    s.userExplode = damp(s.userExplode, s.userTarget, s.userTarget > s.userExplode ? 2.6 : 3.4, dt);
    if (!near(s.userExplode, s.userTarget, 1e-3)) moving = true;
    else s.userExplode = s.userTarget;
    const now = performance.now();
    const held = s.dragging || now - s.releasedAt < 3000 || s.userTarget > 0.5;
    if (hero.tick(now, dt, { leave: s.p > 0.004, busy: held, pointer: s.pointer, width, height })) {
      moving = true;
      s.shadowDirty = true; // the robot on show moves every frame
    }
    if (drawing(dt)) {
      moving = true;
      s.shadowDirty = true;
    }
    return moving;
  }

  function render() {
    apply(s.p);
    if (s.shadowDirty) {
      renderer.shadowMap.needsUpdate = true;
      contact.render(renderer, scene);
      s.shadowDirty = false;
    }
    renderer.render(scene, camera);
  }

  function loop(now: number) {
    if (!visible) { running = false; return; }
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    const moving = step(dt);
    render();
    opts.onFrame(project(), readout);
    opts.onHero?.(hero.word, hero.chars);
    if (first) {
      first = false;
      opts.onFirstFrame();
      // Doodle holds a little longer on arrival, while the next robot loads.
      hero.prepare(now);
      invalidate();
    }

    // Fewer pixels if frames run long while moving.
    sampled++;
    if (dt > 1 / 45) slow++;
    if (sampled >= 60) {
      if (slow > 20 && dpr > 1) { dpr = Math.max(1, dpr - 0.25); resize(); }
      sampled = 0; slow = 0;
    }
    if (moving) requestAnimationFrame(loop);
    else running = false;
  }

  function frame(w: number, h: number) {
    width = w; height = h;
    const aspect = w / h;
    camera.aspect = aspect;
    camera.fov = aspect >= 0.9 ? FRAMING.vfov : MathUtils.radToDeg(2 * Math.atan(Math.tan(degToRad(FRAMING.hfovPortrait / 2)) / aspect));
    camera.updateProjectionMatrix();
    // Shift the frame so the subject sits below the headline.
    camera.projectionMatrix.elements[9] = aspect >= 0.9 ? FRAMING.shiftLandscape : FRAMING.shiftPortrait;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    frame(w, h);
    s.shadowDirty = true;
    invalidate();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  const onVisibility = () => { visible = !document.hidden; if (visible) invalidate(); };
  document.addEventListener("visibilitychange", onVisibility);

  resize();
  apply(0);
  renderer.compile(scene, camera);
  hero.compile();
  invalidate();

  return {
    setProgress(p: number) {
      if (p === s.p) return;
      s.p = p;
      invalidate();
    },
    still(w: number, h: number, p: number) {
      const saved = { ...s };
      const restore = hero.doodleOnly();
      Object.assign(s, { aimX: 0, aimY: 0, lookX: 0, lookY: 0, orbitAz: 0, orbitEl: 0, userExplode: 0, userTarget: 0 });
      renderer.setPixelRatio(1);
      renderer.setSize(w, h, false);
      frame(w, h);
      apply(p, true);
      trail.visible = false;
      renderer.shadowMap.needsUpdate = true;
      contact.render(renderer, scene);
      renderer.render(scene, camera);
      const image = canvas.toDataURL("image/webp", 0.9);
      const labels = project().map((l) => ({ id: l.id, x: l.x / w, y: l.y / h }));
      Object.assign(s, saved);
      restore();
      resize();
      return { image, labels, readout: { ...readout } };
    },
    dispose() {
      hero.dispose();
      observer.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("visibilitychange", onVisibility);
      contact.dispose();
      renderer.dispose();
    },
  };
}
