// Packs the robots shown in the opening frame, one compact glTF binary each, so the page can fetch
// every robot just before its turn.
//   node scripts/pack_fleet.mjs [robots dir]
// writes public/fleet/<slug>.glb and src/fleet.json (order and request endings).
// Each robot is a Mango build: robot.json lists its parts with material and colour, and every part
// is an STL in the robot's own frame (millimetres, +Z up). Parts are turned to face +Y like
// Doodle's CAD frame, centred on the floor, merged by surface, simplified to a fraction of a
// millimetre and given creased normals, so flat faces stay crisp and curves stay smooth.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { BufferAttribute, BufferGeometry, Matrix4 } from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { mergeGeometries, mergeVertices, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { quantize, reorder } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";

const dir = process.argv[2] ?? process.env.FLEET ?? "../mango-countless/render/robots";
const outDir = "public/fleet";
await mkdir(outDir, { recursive: true });

// The robots in the order the opening frame shows them, each with the end of its request.
// Doodle opens the sequence from its own model (public/doodle.glb), so it is not packed here.
export const FLEET = [
  ["quadruped", "walks."],
  ["sweep", "cleans the floor."],
  ["scara", "writes my name."],
  ["suntracker", "follows the sun."],
  ["fetch", "plays fetch."],
  ["lamp", "lights my desk."],
  ["rover", "explores the garden."],
  ["musician", "plays music."],
  ["balancer", "balances."],
  ["sorter", "sorts my LEGO."],
  ["butler", "carries my tea."],
  ["gardener", "waters my plants."],
  ["arm", "picks things up."],
  ["racer", "races."],
  ["feeder", "feeds the cat."],
];

const SMALLEST = 5; // mm: fasteners below this vanish at the opening frame's scale
const ERROR = 0.3; // mm of simplification error: about a pixel at the opening frame's scale
const CREASE = (60 * Math.PI) / 180; // machined edges are ~90°, so only real corners split the normals

/** The surface a part gets in the scene, from its bill-of-materials entry. */
function surface(part) {
  const m = `${part.material ?? ""}`;
  if (/PCB|FR-?4/i.test(m)) return "pcb";
  if (/lithium|battery|cell/i.test(m)) return "battery";
  if (/rubber|silicone|TPU|tyre|tire/i.test(m)) return "rubber";
  if (part.printed || /PETG|PLA|ASA|nylon/i.test(m)) return "printed";
  if (/^(polymer|ABS)/i.test(m)) return "plastic";
  if (/steel|alumin|brass|zinc|copper|metal/i.test(m)) return "metal";
  return "plastic";
}

const TURN = { "+y": 0, "-y": Math.PI, "+x": Math.PI / 2, "-x": -Math.PI / 2 };
const stl = new STLLoader();
await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
const summary = [];
const manifest = [];
let total = 0;

for (const [slug, word] of FLEET) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene(slug);
  const materials = new Map();
  const material = (name) => materials.get(name) ?? materials.set(name, doc.createMaterial(name)).get(name);
  const base = path.join(dir, slug);
  const robot = JSON.parse(await readFile(path.join(base, "robot.json"), "utf8"));
  const turn = new Matrix4().makeRotationZ(TURN[robot.frame?.forward ?? "+y"] ?? 0);

  // Load, turn and group the parts by surface and colour.
  const groups = new Map();
  let kept = 0;
  for (const part of robot.parts) {
    if (!part.stl) continue;
    const size = Math.max(...part.max.map((v, i) => v - part.min[i]));
    if (size < SMALLEST) continue;
    const bytes = await readFile(path.join(base, part.stl));
    const g = stl.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    g.deleteAttribute("normal");
    g.applyMatrix4(turn);
    const key = `${surface(part)}:${(part.color ?? "#9a968c").toLowerCase()}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(g);
    kept++;
  }

  // Centre on the floor: the footprint's middle at the origin, the lowest point at z = 0.
  const merged = [...groups.entries()].map(([key, list]) => [key, mergeGeometries(list)]);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const [, g] of merged) {
    g.computeBoundingBox();
    const b = g.boundingBox;
    for (const [i, a] of ["x", "y", "z"].entries()) { lo[i] = Math.min(lo[i], b.min[a]); hi[i] = Math.max(hi[i], b.max[a]); }
  }
  const shift = new Matrix4().makeTranslation(-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]);

  const node = doc.createNode(slug).setExtras({ word, size: hi.map((v, i) => Math.round((v - lo[i]) * 10) / 10) });
  scene.addChild(node);
  let triangles = 0;
  for (const [key, g0] of merged) {
    g0.applyMatrix4(shift);
    // Weld, simplify within a fixed error in millimetres, then split normals at creases.
    const welded = mergeVertices(g0, 1e-3);
    const pos = welded.getAttribute("position").array;
    const [idx] = MeshoptSimplifier.simplify(new Uint32Array(welded.index.array), new Float32Array(pos), 3, 0, ERROR, ["ErrorAbsolute"]);
    const simple = new BufferGeometry();
    simple.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
    simple.setIndex(new BufferAttribute(idx, 1));
    const creased = mergeVertices(toCreasedNormals(simple, CREASE), 1e-4);
    triangles += creased.index.count / 3;
    const prim = doc.createPrimitive()
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(new Float32Array(creased.getAttribute("position").array)).setBuffer(buffer))
      .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(new Float32Array(creased.getAttribute("normal").array)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(new Uint32Array(creased.index.array)).setBuffer(buffer))
      .setMaterial(material(key));
    node.addChild(doc.createNode(`${slug}:${key}`).setMesh(doc.createMesh(key).addPrimitive(prim)));
  }
  await doc.transform(
    reorder({ encoder: MeshoptEncoder }),
    quantize({ quantizePosition: 12, quantizeNormal: 8 }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  const file = path.join(outDir, `${slug}.glb`);
  await io.write(file, doc);
  const kb = (await readFile(file)).length / 1024;
  total += kb;
  manifest.push({ slug, word });
  summary.push(`${slug.padEnd(11)} ${String(kept).padStart(3)} parts, ${String(merged.length).padStart(2)} surfaces, ${String(Math.round(triangles / 1000)).padStart(2)}k triangles, ${kb.toFixed(0).padStart(3)} KB, ${node.getExtras().size.join(" × ")} mm`);
}

await writeFile("src/fleet.json", JSON.stringify(manifest, null, 2) + "\n");
console.log(summary.join("\n"));
console.log(`${outDir}/: ${manifest.length} robots, ${total.toFixed(0)} KB`);
