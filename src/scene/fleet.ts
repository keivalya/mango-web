// The other robots of the opening frame: Mango builds made from one-line requests, each packed by
// scripts/pack_fleet.mjs into public/fleet/<slug>.glb in Doodle's CAD frame (millimetres, +Y
// forward, +Z up, the footprint centred on the floor). They load one at a time, just before their
// turn, and share Doodle's surfaces: printed layers, brushed metal, rubber, solder mask.

import { Box3, BufferAttribute, Color, DoubleSide, Group, MathUtils, Matrix4, Mesh, MeshPhysicalMaterial, Vector3, type BufferGeometry, type Plane } from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { detailed } from "./materials";

export type FleetEntry = { slug: string; word: string };

export type FleetRobot = {
  slug: string;
  /** In the world: CAD frame turned upright and scaled to the opening frame. */
  root: Group;
  meshes: Mesh[];
  /** Top of the robot in world units, for the print sweep. */
  top: number;
};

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
export function fleetMaterials(clip: Plane) {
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
      case "battery":
        m = detailed(new MeshPhysicalMaterial({ color, roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.35 }), { surface: GRAIN }, "fleet-battery");
        break;
      default:
        m = detailed(new MeshPhysicalMaterial({ color, roughness: 0.44, clearcoat: 0.15, clearcoatRoughness: 0.4 }), { surface: GRAIN }, "fleet-plastic");
    }
    m.clippingPlanes = [clip];
    m.side = DoubleSide;
    cache.set(name, m);
    return m;
  };
}

/** How the opening camera looks at the floor, and Doodle as it sees it. */
export type OpeningView = { azimuth: number; elevation: number; doodle: Silhouette };

/** Loads one robot and places it, CAD frame upright and scaled to fit, at Doodle's spot. */
export async function loadRobot(loader: GLTFLoader, url: string, entry: FleetEntry, material: (name: string) => MeshPhysicalMaterial, view: OpeningView): Promise<FleetRobot> {
  const gltf = await loader.loadAsync(url);
  const cad = new Group();
  cad.rotation.x = -Math.PI / 2;
  const meshes: Mesh[] = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((node) => {
    const mesh = node as Mesh;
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
    g.computeBoundingBox();
    const placed = new Mesh(g, material(String((mesh.material as { name?: string }).name ?? "")));
    placed.castShadow = true;
    placed.receiveShadow = true;
    cad.add(placed);
    meshes.push(placed);
  });
  const identity = new Matrix4();
  const seen = silhouette(meshes.map((m) => [m.geometry, identity]), view.azimuth, view.elevation);
  cad.scale.setScalar(0.01 * fitScale(seen, view.doodle));
  const root = new Group();
  root.add(cad);
  root.visible = false;
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root);
  return { slug: entry.slug, root, meshes, top: box.max.y };
}
