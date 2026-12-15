// The change from one robot to the next: the first goes to vapour, the cloud drifts and turns, and
// it settles into the next. Each point leaves its surface the moment the dissolve reaches it and
// lands where the next robot's surface forms, by the same noise the materials dissolve with, so the
// points and the surfaces always agree.

import { BufferAttribute, BufferGeometry, NormalBlending, Points, ShaderMaterial, Vector3 } from "three";
import { NOISE_GLSL } from "./materials";
import { SAMPLES, type Surface } from "./fleet";
import { OVERLAY } from "./shadow";

/** The share of the change each robot takes: the first is gone by LEAVE, the next starts at ARRIVE. */
export const LEAVE = 0.46, ARRIVE = 0.54;

const vertex = /* glsl */ `
${NOISE_GLSL}
uniform float uT, uTime, uPixels, uGrainA, uGrainB, uSpread;
attribute vec3 aFrom, aTo, aFromCad, aToCad, aColorFrom, aColorTo;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float leave = mg_vapour(aFromCad, uGrainA) * ${LEAVE.toFixed(2)};
  float land = ${ARRIVE.toFixed(2)} + (1.0 - mg_vapour(aToCad, uGrainB)) * ${(1 - ARRIVE).toFixed(2)};
  float u = clamp((uT - leave) / max(land - leave, 1e-3), 0.0, 1.0);
  float e = u * u * (3.0 - 2.0 * u);
  // A drift up and out of the first robot, a slow turn about the vertical, then down into the next.
  vec3 up = vec3(0.0, 1.0, 0.0);
  vec3 c1 = aFrom + (up * (0.35 + 0.5 * aSeed.x) + vec3(aSeed.y - 0.5, 0.0, aSeed.z - 0.5) * 0.9) * uSpread;
  vec3 c2 = aTo + (up * (0.45 + 0.5 * aSeed.z) + vec3(aSeed.w - 0.5, 0.0, aSeed.x - 0.5) * 0.9) * uSpread;
  float k = 1.0 - e;
  vec3 p = k * k * k * aFrom + 3.0 * k * k * e * c1 + 3.0 * k * e * e * c2 + e * e * e * aTo;
  float a = (aSeed.w - 0.5) * 2.4 * sin(3.14159 * e) + uTime * 0.6 * sin(3.14159 * e);
  vec2 r = vec2(cos(a), sin(a));
  p.xz = mat2(r.x, -r.y, r.y, r.x) * p.xz;
  float flight = sin(3.14159 * e);
  vColor = mix(aColorFrom, aColorTo, smoothstep(0.35, 0.75, e));
  vAlpha = (uT > leave && uT < land) ? (0.9 - 0.5 * flight) * smoothstep(0.0, 0.06, u) * (1.0 - smoothstep(0.92, 1.0, u)) : 0.0;
  vec4 view = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * view;
  gl_PointSize = uPixels * (0.85 + 2.1 * flight * (0.5 + aSeed.y)) / -view.z;
}
`;

const fragment = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = dot(d, d) * 4.0;
  if (r > 1.0 || vAlpha <= 0.001) discard;
  gl_FragColor = vec4(vColor, vAlpha * (1.0 - r) * (1.0 - r));
  #include <colorspace_fragment>
}
`;

export class Vapour {
  readonly points: Points;
  private readonly geometry = new BufferGeometry();
  private readonly material: ShaderMaterial;
  private readonly attr: Record<string, BufferAttribute> = {};

  constructor() {
    const n = SAMPLES;
    for (const [name, size] of [["aFrom", 3], ["aTo", 3], ["aFromCad", 3], ["aToCad", 3], ["aColorFrom", 3], ["aColorTo", 3], ["aSeed", 4]] as const) {
      this.attr[name] = new BufferAttribute(new Float32Array(n * size), size);
      this.geometry.setAttribute(name, this.attr[name]);
    }
    // Three needs a position to count the points; the shader places them itself.
    this.geometry.setAttribute("position", new BufferAttribute(new Float32Array(n * 3), 3));
    let seed = 11;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const s = this.attr.aSeed.array as Float32Array;
    for (let i = 0; i < s.length; i++) s[i] = rand();
    this.material = new ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: { uT: { value: 0 }, uTime: { value: 0 }, uPixels: { value: 300 }, uGrainA: { value: 0.12 }, uGrainB: { value: 0.12 }, uSpread: { value: 0.5 } },
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
    });
    this.points = new Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 4;
    this.points.layers.set(OVERLAY);
  }

  /** Points on a robot as it stands now, in world space, into one end of the change. */
  private load(surface: Surface, end: "From" | "To") {
    const world = this.attr[`a${end}`].array as Float32Array;
    const cad = this.attr[`a${end}Cad`].array as Float32Array;
    const color = this.attr[`aColor${end}`].array as Float32Array;
    const v = new Vector3();
    for (let i = 0; i < SAMPLES; i++) {
      v.fromArray(surface.local, i * 3).applyMatrix4(surface.owners[surface.owner[i]].matrixWorld);
      world.set([v.x, v.y, v.z], i * 3);
    }
    cad.set(surface.local);
    color.set(surface.color);
    for (const name of [`a${end}`, `a${end}Cad`, `aColor${end}`]) this.attr[name].needsUpdate = true;
  }

  /** Begins a change between two robots, each posed as it will be seen. */
  start(from: Surface, to: Surface, spread: number) {
    this.load(from, "From");
    this.load(to, "To");
    this.material.uniforms.uGrainA.value = from.grain;
    this.material.uniforms.uGrainB.value = to.grain;
    this.material.uniforms.uSpread.value = spread;
    this.points.visible = true;
  }

  /** t: 0 at the start of the change, 1 at its end; pixels: point size scale for the framing. */
  update(t: number, time: number, pixels: number) {
    this.material.uniforms.uT.value = t;
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uPixels.value = pixels;
    if (t >= 1) this.points.visible = false;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
