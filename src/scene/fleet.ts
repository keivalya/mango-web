// The other robots of the opening frame: Mango builds made from one-line requests, each packed by
// scripts/pack_fleet.mjs into public/fleet/<slug>.glb in Doodle's CAD frame (millimetres, +Y
// forward, +Z up, the footprint centred on the floor). They load one at a time, just before their
// turn, and share Doodle's surfaces: printed layers, brushed metal, rubber, solder mask.
//
// Every part keeps its identity: the surfaces are merged by material, but each vertex carries its
// part, and each part is a bone. A part's pose is its joint chain from Mango's kinematic replay,
// the product of turns about each joint's axis through its origin, as the replay defines it.

import { Bone, Box3, BufferAttribute, Color, DoubleSide, Group, MathUtils, Matrix4, MeshPhysicalMaterial, Skeleton, SkinnedMesh, Vector3, type BufferGeometry, type Object3D } from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { detailed } from "./materials";

export type FleetEntry = { slug: string; word: string };
type Link = { j: string; a: [number, number, number]; o: [number, number, number] };
/** Mango's kinematic replay at a fixed rate: each joint's angle in degrees, and where a tool draws,
 *  the tool's path (x, y in mm, 1 while the pen is down). */
export type Replay = { duration: number; hz: number; joints: Record<string, number[]>; tool?: [number, number, number][] };

/** A robot as the opening camera sees it (mm): its width, and how far it reaches above and below
 *  the spot on the floor it stands on. */
export type Silhouette = { width: number; above: number; below: number };

/** Measures CAD-frame surfaces (mm, +Y forward, +Z up) from a camera at this azimuth and elevation
 *  (degrees), each geometry placed in the CAD frame by its matrix. */
export function silhouette(parts: [BufferGeometry, Matrix4][], azimuth: number, elevation: number): Silhouette {
  const az = MathUtils.degToRad(azimuth), el = MathUtils.degToRad(elevation);
  // Toward the camera, in the world, where the CAD frame stands as (x, z, −y).
  const back = new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
  const right = new Vector3(back.z, 0, -back.x).normalize();
  const up = new Vector3().crossVectors(back, right);
  let left = Infinity, rightmost = -Infinity, top = -Infinity, bottom = Infinity;
  const v = new Vector3();
  for (const [geometry, matrix] of parts) {
    const a = geometry.getAttribute("position");
    for (let i = 0; i < a.count; i++) {
      v.fromBufferAttribute(a, i).applyMatrix4(matrix);
      const x = v.x * right.x + v.z * right.y - v.y * right.z;
      const y = v.x * up.x + v.z * up.y - v.y * up.z;
      if (x < left) left = x;
      if (x > rightmost) rightmost = x;
      if (y > top) top = y;
      if (y < bottom) bottom = y;
    }
  }
  return { width: rightmost - left, above: top, below: -bottom };
}

// Each robot takes Doodle's place in the opening frame, the camera kept still: no taller on screen
// than Doodle, so the request above stays clear, at most a third wider, and reaching a little
// further toward the bottom edge, where the frame has room.
const FIT = { width: 1.35, above: 1, below: 2.2, most: 1.6 };

/** Scale that fits a robot into Doodle's place in the opening frame. */
export function fitScale(robot: Silhouette, doodle: Silhouette): number {
  const room = (have: number, want: number) => have / Math.max(want, 1e-3);
  return Math.min(room(doodle.width * FIT.width, robot.width), room(doodle.above * FIT.above, robot.above), room(doodle.below * FIT.below, robot.below), FIT.most);
}

const PRINTED = /* glsl */ `
  float layer = vCad.z / 0.2;
  float lines = smoothstep(0.0, 1.0, abs(fract(layer) - 0.5) * 2.0);
  float fade = 1.0 - smoothstep(0.12, 0.45, fwidth(layer));
  mgBump = lines * 0.03 * fade;
  diffuseColor.rgb *= 1.0 - 0.03 * lines * fade;
  diffuseColor.rgb *= 0.985 + 0.03 * mg_noise(vCad * 0.35);
  roughnessFactor = clamp(roughnessFactor + 0.05 * (mg_noise(vCad * 1.7) - 0.5), 0.0, 1.0);
`;
const BRUSHED = /* glsl */ `
  float brush = mg_noise(vec3(vCad.x * 9.0, vCad.y * 0.25, vCad.z * 9.0));
  roughnessFactor = clamp(roughnessFactor + 0.08 * (brush - 0.5), 0.0, 1.0);
  diffuseColor.rgb *= 0.97 + 0.05 * brush;
`;
const GRAIN = /* glsl */ `diffuseColor.rgb *= 0.97 + 0.06 * mg_noise(vCad * 1.2);`;

/** One material per surface and colour, shared by every robot that uses it. */
export function fleetMaterials() {
  const cache = new Map<string, MeshPhysicalMaterial>();
  return (name: string): MeshPhysicalMaterial => {
    const hit = cache.get(name);
    if (hit) return hit;
    const [kind, hex] = name.split(":");
    const color = new Color(hex || "#9a968c");
    let m: MeshPhysicalMaterial;
    switch (kind) {
      case "printed":
        m = detailed(new MeshPhysicalMaterial({ color, roughness: 0.5, sheen: 0.25, sheenRoughness: 0.6, sheenColor: new Color("#fff4dc"), clearcoat: 0.08, clearcoatRoughness: 0.6 }), { surface: PRINTED, bump: 1 }, "fleet-printed");
        break;
      case "metal":
        m = detailed(new MeshPhysicalMaterial({ color, metalness: 1, roughness: 0.32 }), { surface: BRUSHED }, "fleet-metal");
        break;
      case "rubber":
        m = detailed(new MeshPhysicalMaterial({ color, roughness: 0.68 }), { surface: GRAIN }, "fleet-rubber");
        break;
      case "pcb":
        m = detailed(new MeshPhysicalMaterial({ color, roughness: 0.38, clearcoat: 0.55, clearcoatRoughness: 0.22 }), { surface: GRAIN }, "fleet-pcb");
        break;
      case "solar":
        m = detailed(new MeshPhysicalMaterial({ color: new Color("#16243a"), roughness: 0.22, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08 }), { surface: GRAIN }, "fleet-solar");
        break;
      case "emit":
        m = detailed(new MeshPhysicalMaterial({ color: new Color("#fff6e4"), roughness: 0.6, emissive: new Color("#fff1d6"), emissiveIntensity: 1.4 }), { surface: GRAIN }, "fleet-emit");
        break;
      case "battery":
        m = detailed(new MeshPhysicalMaterial({ color, roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.35 }), { surface: GRAIN }, "fleet-battery");
        break;
      default:
        m = detailed(new MeshPhysicalMaterial({ color, roughness: 0.44, clearcoat: 0.15, clearcoatRoughness: 0.4 }), { surface: GRAIN }, "fleet-plastic");
    }
    m.side = DoubleSide;
    cache.set(name, m);
    return m;
  };
}

/** How the opening camera looks at the floor, and Doodle as it sees it. */
export type OpeningView = { azimuth: number; elevation: number; doodle: Silhouette };

/** Points spread evenly over a robot's surfaces, for the vapour. Each sits in the frame of the
 *  object that carries it (`owners`, whose world matrix places it), in CAD mm, with its colour. */
export type Surface = { local: Float32Array; owner: Uint16Array; color: Float32Array; owners: Object3D[]; grain: number };
export const SAMPLES = 7000;

/** Seeded, so every visit dissolves the same way. */
function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Samples surfaces evenly by area. `owner` names the carrying object of a vertex. */
export function sampleSurface(sources: { geometry: BufferGeometry; color: Color; owner: (vertex: number) => number }[], owners: Object3D[], grain: number): Surface {
  const tris: [number, number, number, number][] = []; // source, a, b, c
  const areas: number[] = [];
  let total = 0;
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  sources.forEach((src, k) => {
    const pos = src.geometry.getAttribute("position"), index = src.geometry.getIndex();
    const count = index ? index.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const [i0, i1, i2] = index ? [index.getX(i), index.getX(i + 1), index.getX(i + 2)] : [i, i + 1, i + 2];
      a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
      total += b.sub(a).cross(c.sub(a)).length() / 2;
      areas.push(total);
      tris.push([k, i0, i1, i2]);
    }
  });
  const rand = random(7);
  const local = new Float32Array(SAMPLES * 3), owner = new Uint16Array(SAMPLES), color = new Float32Array(SAMPLES * 3);
  for (let n = 0; n < SAMPLES; n++) {
    const target = rand() * total;
    let lo = 0, hi = areas.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (areas[mid] < target) lo = mid + 1; else hi = mid; }
    const [k, i0, i1, i2] = tris[lo];
    const pos = sources[k].geometry.getAttribute("position");
    let u = rand(), v = rand();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
    a.multiplyScalar(1 - u - v).addScaledVector(b, u).addScaledVector(c, v);
    local.set([a.x, a.y, a.z], n * 3);
    owner[n] = sources[k].owner(i0);
    const col = sources[k].color, lift = 0.94 + 0.12 * rand();
    color.set([Math.min(1, col.r * lift), Math.min(1, col.g * lift), Math.min(1, col.b * lift)], n * 3);
  }
  return { local, owner, color, owners, grain };
}

export type Part = {
  index: number;
  id: string;
  /** Joint chain, or −1 for a part fixed to the frame. */
  chain: number;
  bone: Bone;
  /** At rest, in CAD mm. */
  box: Box3;
  centre: Vector3;
  /** The exploded view: where the part flies (mm) and a slight turn about its own centre. */
  out: Vector3;
  spin: Vector3;
  turn: number;
};

const T = new Matrix4(), R = new Matrix4(), axisV = new Vector3();

/** One robot of the opening frame, posable on its joints. */
export class FleetRobot {
  readonly root = new Group();
  /** CAD frame turned upright and scaled to fit: parts, and any props an act adds, live in here. */
  readonly cad = new Group();
  readonly meshes: SkinnedMesh[] = [];
  readonly parts: Part[] = [];
  readonly byId = new Map<string, Part>();
  /** Joint angles now (degrees), by joint name. */
  readonly angles: Record<string, number> = {};
  /** Whole-robot motion in the CAD frame: a balance, a bump, a shiver. */
  readonly base = new Matrix4();
  /** A part's own pose in the CAD frame, replacing its chain: a ball in flight, a brick in a bin. */
  readonly overrides = new Map<number, Matrix4>();
  /** 0 assembled, 1 fully exploded. */
  explode = 0;
  readonly box = new Box3();
  surface!: Surface;
  private readonly chainM: Matrix4[];

  constructor(readonly slug: string, readonly scale: number, readonly chains: Link[][], readonly replay: Replay | null) {
    this.chainM = chains.map(() => new Matrix4());
    this.cad.rotation.x = -Math.PI / 2;
    this.cad.scale.setScalar(0.01 * scale);
    this.root.add(this.cad);
    this.root.visible = false;
  }

  part(id: string): Part | undefined {
    return this.byId.get(id);
  }

  /** A joint's angle t seconds into the replay, looping. Joints that keep turning (wheels, augers,
   *  a carousel) carry on round; the others ease back to their start over the loop's last moments. */
  jointAt(name: string, t: number): number {
    const r = this.replay, v = r?.joints[name];
    if (!r || !v) return 0;
    const n = v.length, loops = Math.floor(t / r.duration);
    const u = ((t - loops * r.duration) / r.duration) * (n - 1);
    const i = Math.min(n - 2, Math.floor(u)), f = u - i;
    const value = v[i] + (v[i + 1] - v[i]) * f;
    const drift = v[n - 1] - v[0];
    if (Math.abs(drift) >= 90) return value + loops * drift;
    const tail = MathUtils.smoothstep(u / (n - 1), 0.93, 1);
    return value - drift * tail;
  }

  /** Sets every joint from the replay at time t. */
  play(t: number) {
    if (!this.replay) return;
    for (const name in this.replay.joints) this.angles[name] = this.jointAt(name, t);
  }

  /** A chain's pose now: turns about each joint's axis through its origin, base to tip. */
  chainMatrix(chain: number, out = new Matrix4()): Matrix4 {
    out.identity();
    for (const l of this.chains[chain] ?? []) {
      const angle = MathUtils.degToRad(this.angles[l.j] ?? 0);
      T.makeTranslation(l.o[0], l.o[1], l.o[2]);
      out.multiply(T);
      out.multiply(R.makeRotationAxis(axisV.set(l.a[0], l.a[1], l.a[2]).normalize(), angle));
      out.multiply(T.makeTranslation(-l.o[0], -l.o[1], -l.o[2]));
    }
    return out;
  }

  /** Poses every part from the joint angles, the base, any overrides and the explode. */
  update() {
    this.chains.forEach((_, c) => this.chainMatrix(c, this.chainM[c]));
    const e = this.explode;
    for (const part of this.parts) {
      const m = part.bone.matrix.copy(this.base);
      if (e > 0) m.multiply(T.makeTranslation(part.out.x * e, part.out.y * e, part.out.z * e));
      const own = this.overrides.get(part.index);
      if (own) m.multiply(own);
      else if (part.chain >= 0) m.multiply(this.chainM[part.chain]);
      if (e > 0 && part.turn) {
        m.multiply(T.makeTranslation(part.centre.x, part.centre.y, part.centre.z));
        m.multiply(R.makeRotationAxis(part.spin, part.turn * e));
        m.multiply(T.makeTranslation(-part.centre.x, -part.centre.y, -part.centre.z));
      }
    }
    this.root.updateMatrixWorld(true);
  }

  /** A point of a part (CAD mm, at rest) where it is now, in the CAD frame. */
  where(part: Part, local: Vector3, out = new Vector3()): Vector3 {
    return out.copy(local).applyMatrix4(part.bone.matrix);
  }
}

/** Loads one robot and places it, CAD frame upright and scaled to fit, at Doodle's spot. */
export async function loadRobot(loader: GLTFLoader, url: string, entry: FleetEntry, material: (name: string) => MeshPhysicalMaterial, view: OpeningView): Promise<FleetRobot> {
  const gltf = await loader.loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  let info: { parts: { id: string; chain?: number }[]; chains: Link[][]; replay: Replay | null } | undefined;
  const found: { geometry: BufferGeometry; name: string }[] = [];
  gltf.scene.traverse((node) => {
    if (node.userData.parts) info = node.userData as typeof info;
    const mesh = node as SkinnedMesh;
    if (!mesh.isMesh) return;
    // Back to float millimetres, so the surface shaders read CAD coordinates from the positions.
    const g = mesh.geometry;
    for (const name of ["position", "normal"]) {
      const a = g.getAttribute(name);
      const out = new Float32Array(a.count * 3);
      for (let i = 0; i < a.count; i++) out.set([a.getX(i), a.getY(i), a.getZ(i)], i * 3);
      g.setAttribute(name, new BufferAttribute(out, 3));
    }
    g.applyMatrix4(mesh.matrixWorld);
    found.push({ geometry: g, name: String((mesh.material as { name?: string }).name ?? "") });
  });
  if (!info) throw new Error(`${entry.slug}: no part list`);

  const identity = new Matrix4();
  const seen = silhouette(found.map((f) => [f.geometry, identity]), view.azimuth, view.elevation);
  const robot = new FleetRobot(entry.slug, fitScale(seen, view.doodle), info.chains, info.replay);

  // Each part a bone in the CAD frame, with its box at rest.
  const boxes = info.parts.map(() => new Box3());
  const v = new Vector3();
  for (const { geometry } of found) {
    const pos = geometry.getAttribute("position"), tag = geometry.getAttribute("_part");
    for (let i = 0; i < pos.count; i++) boxes[tag.getX(i)].expandByPoint(v.fromBufferAttribute(pos, i));
  }
  for (const b of boxes) if (!b.isEmpty()) robot.box.union(b);
  const centre = robot.box.getCenter(new Vector3());
  const reach = robot.box.getSize(new Vector3()).length() / 2;
  const rand = random(robot.slug.length * 131 + 17);
  info.parts.forEach((p, index) => {
    const bone = new Bone();
    bone.matrixAutoUpdate = false;
    robot.cad.add(bone);
    const box = boxes[index], c = box.getCenter(new Vector3());
    // Exploded view: out from the robot's centre and a little up, further for parts far out; the
    // big frame parts barely move, so the robot stays legible.
    const d = c.clone().sub(centre);
    const far = Math.min(1, d.length() / reach);
    const dir = d.lengthSq() < 1 ? new Vector3(0, 0, 1) : d.normalize();
    dir.z = dir.z * 0.8 + 0.32;
    dir.normalize();
    const bulk = box.getSize(new Vector3()).length() / (2 * reach);
    const out = dir.multiplyScalar(reach * (0.16 + 0.46 * far) * (bulk > 0.55 ? 0.2 : 1));
    // Never above the robot's own top: the headline sits just over it.
    out.z = Math.min(out.z, Math.max(0, robot.box.max.z - box.max.z));
    const spin = new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
    const part: Part = { index, id: p.id, chain: p.chain ?? -1, bone, box, centre: c, out, spin, turn: bulk > 0.55 ? 0 : 0.12 + 0.2 * rand() };
    robot.parts.push(part);
    robot.byId.set(p.id, part);
  });
  robot.root.updateMatrixWorld(true);
  const skeleton = new Skeleton(robot.parts.map((p) => p.bone));
  for (const { geometry, name } of found) {
    const tag = geometry.getAttribute("_part");
    const index = new Uint16Array(tag.count * 4), weight = new Float32Array(tag.count * 4);
    for (let i = 0; i < tag.count; i++) { index[i * 4] = tag.getX(i); weight[i * 4] = 1; }
    geometry.setAttribute("skinIndex", new BufferAttribute(index, 4));
    geometry.setAttribute("skinWeight", new BufferAttribute(weight, 4));
    geometry.computeBoundingBox();
    const mesh = new SkinnedMesh(geometry, material(name));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // parts leave the rest-pose bounds when they move or explode
    robot.cad.add(mesh);
    mesh.bind(skeleton);
    robot.meshes.push(mesh);
  }
  robot.surface = sampleSurface(
    robot.meshes.map((m) => { const tag = m.geometry.getAttribute("_part"); return { geometry: m.geometry, color: (m.material as MeshPhysicalMaterial).color, owner: (i: number) => tag.getX(i) }; }),
    robot.parts.map((p) => p.bone),
    0.12 * robot.scale,
  );
  robot.play(0);
  robot.update();
  return robot;
}
