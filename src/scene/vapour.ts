// The change from one robot to the next: a slow, light whirlwind. Each point leaves its robot the
// moment the dissolve reaches it, is drawn into a funnel that touches down at the robots' spot and
// widens as it rises, turns unhurriedly, and spirals down to land where the next robot's surface
// forms, by the same noise the materials dissolve with, so the points and the surfaces always agree.
// Both robots keep working through the change, so both ends of every point follow the parts they
// belong to, frame by frame. Each point keeps its robot's colour, richer in flight, and is drawn as
// a short streak along its own motion, so the spin reads at a glance.

import { BufferAttribute, BufferGeometry, NormalBlending, Points, ShaderMaterial, Vector2, Vector3 } from "three";
import { NOISE_GLSL } from "./materials";
import { SAMPLES, type Surface } from "./fleet";
import { OVERLAY } from "./shadow";

/** The share of the change each robot takes: the first is gone by LEAVE, the next starts at ARRIVE. */
export const LEAVE = 0.46, ARRIVE = 0.54;

const vertex = /* glsl */ `
${NOISE_GLSL}
uniform float uT, uTime, uPixels, uGrainA, uGrainB, uTop, uFloor, uSpan;
uniform vec2 uAxis, uResolution;
attribute vec3 aFrom, aTo, aFromCad, aToCad, aColorFrom, aColorTo;
attribute vec4 aSeed;
varying vec3 vColor;
varying float vAlpha, vSize, vLength, vWidth;
varying vec2 vDir;
const float TAU = 6.2831853;

// Where the point is at eased progress e: about the funnel's axis, from where it leaves to where it
// lands, plus whole turns at an unhurried pace (none for a short flight), so it always lands exactly.
vec3 whirl(float e, float flight) {
  float lift = sin(3.14159 * e);
  vec2 f = aFrom.xz - uAxis, t = aTo.xz - uAxis;
  float r0 = length(f), r1 = length(t);
  float a0 = atan(f.y, f.x), a1 = atan(t.y, t.x);
  float d = a1 - a0;
  d -= TAU * floor((d + 3.14159) / TAU);
  float a = a0 + (d + TAU * floor(flight * (0.9 + 0.5 * aSeed.x) + 0.35)) * e;
  // Up into the funnel and down again, never above the taller robot: narrow where it touches the
  // ground, wide at the top, each point at its own height.
  float y = mix(aFrom.y, aTo.y, e);
  float h = uFloor + (uTop - uFloor) * (0.03 + 0.97 * aSeed.y);
  y = mix(y, h, pow(lift, 0.6) * 0.8);
  float k = clamp((y - uFloor) / max(uTop - uFloor, 1e-3), 0.0, 1.0);
  float funnel = uSpan * (0.08 + 0.8 * pow(k, 1.4)) * (0.82 + 0.36 * aSeed.z);
  float r = mix(mix(r0, r1, e), funnel, pow(lift, 0.6) * 0.85);
  vec3 p = vec3(uAxis.x + cos(a) * r, y, uAxis.y + sin(a) * r);
  // The column snakes a little, as a whirlwind does.
  p.xz += vec2(sin(uTime * 1.1 + k * 4.0), cos(uTime * 0.9 + k * 3.0)) * 0.04 * uSpan * k * lift;
  return p;
}

void main() {
  float leave = mg_vapour(aFromCad, uGrainA) * ${LEAVE.toFixed(2)};
  float land = ${ARRIVE.toFixed(2)} + (1.0 - mg_vapour(aToCad, uGrainB)) * ${(1 - ARRIVE).toFixed(2)};
  float u = clamp((uT - leave) / max(land - leave, 1e-3), 0.0, 1.0);
  float e = u * u * (3.0 - 2.0 * u);
  float lift = sin(3.14159 * e);

  // The head where the point is, the tail where it was a moment ago, both on screen in pixels.
  float flight = land - leave;
  vec4 head = projectionMatrix * modelViewMatrix * vec4(whirl(e, flight), 1.0);
  vec4 tail = projectionMatrix * modelViewMatrix * vec4(whirl(max(e - 0.035, 0.0), flight), 1.0);
  vec2 h = head.xy / head.w, t = tail.xy / tail.w;
  vec2 move = (h - t) * 0.5 * uResolution;
  float len = min(length(move), 0.05 * uResolution.y);
  vDir = len > 1e-3 ? move / length(move) : vec2(1.0, 0.0);
  vLength = len;
  vWidth = uPixels / head.w * (0.75 + 0.3 * lift * (0.4 + aSeed.w));
  vSize = len + vWidth + 2.0;
  vec2 mid = h - vDir * len / uResolution;
  gl_Position = vec4(mid * head.w, head.z, head.w);
  gl_PointSize = vSize;

  // Its own robot's colour, the leaving one's, then the next one's; richer in flight. The palest go
  // a little deeper so they still read against the page, the darkest lighter, as if lit.
  vec3 c = mix(aColorFrom, aColorTo, smoothstep(0.4, 0.7, e));
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = clamp(mix(vec3(l), c, 1.0 + 0.35 * lift), 0.0, 1.0);
  c *= 1.0 - 0.28 * lift * smoothstep(0.7, 0.95, l);
  vColor = mix(c, vec3(0.62, 0.63, 0.6), 0.55 * lift * (1.0 - smoothstep(0.12, 0.4, l)));
  vAlpha = (uT > leave && uT < land) ? (0.85 - 0.4 * lift) * smoothstep(0.0, 0.05, u) * (1.0 - smoothstep(0.94, 1.0, u)) : 0.0;
}
`;

const fragment = /* glsl */ `
varying vec3 vColor;
varying float vAlpha, vSize, vLength, vWidth;
varying vec2 vDir;
void main() {
  if (vAlpha <= 0.001) discard;
  // Distance from the streak, a segment centred in the sprite, its head ahead along vDir.
  vec2 q = (gl_PointCoord - 0.5) * vSize;
  q.y = -q.y;
  float s = clamp(dot(q, vDir), -0.5 * vLength, 0.5 * vLength);
  float d = length(q - vDir * s) / (0.5 * vWidth);
  if (d > 1.0) discard;
  float along = vLength > 0.5 ? s / vLength + 0.5 : 1.0;
  float core = 1.0 - smoothstep(0.35, 1.0, d);
  gl_FragColor = vec4(vColor, vAlpha * core * mix(0.12, 1.0, along * along));
  #include <colorspace_fragment>
}
`;

export class Vapour {
  readonly points: Points;
  private readonly geometry = new BufferGeometry();
  private readonly material: ShaderMaterial;
  private readonly attr: Record<string, BufferAttribute> = {};
  private readonly v = new Vector3();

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
      uniforms: {
        uT: { value: 0 }, uTime: { value: 0 }, uPixels: { value: 300 }, uGrainA: { value: 0.12 }, uGrainB: { value: 0.12 },
        uTop: { value: 1 }, uFloor: { value: 0 }, uSpan: { value: 1 }, uAxis: { value: new Vector2() }, uResolution: { value: new Vector2(1, 1) },
      },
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

  /** Where each point's part holds it now, in world space. */
  private place(surface: Surface, end: "From" | "To") {
    const world = this.attr[`a${end}`].array as Float32Array;
    const v = this.v;
    for (let i = 0; i < SAMPLES; i++) {
      v.fromArray(surface.local, i * 3).applyMatrix4(surface.owners[surface.owner[i]].matrixWorld);
      world[i * 3] = v.x; world[i * 3 + 1] = v.y; world[i * 3 + 2] = v.z;
    }
    this.attr[`a${end}`].needsUpdate = true;
  }

  /** Begins a change between two robots, each posed as it is seen now. */
  start(from: Surface, to: Surface) {
    this.place(from, "From");
    this.place(to, "To");
    for (const [surface, end] of [[from, "From"], [to, "To"]] as const) {
      (this.attr[`a${end}Cad`].array as Float32Array).set(surface.local);
      (this.attr[`aColor${end}`].array as Float32Array).set(surface.color);
      this.attr[`a${end}Cad`].needsUpdate = this.attr[`aColor${end}`].needsUpdate = true;
    }
    // The funnel stands on the robots' shared centre, as tall as the taller and as wide as both.
    const a = this.attr.aFrom.array as Float32Array, b = this.attr.aTo.array as Float32Array;
    let x = 0, z = 0, top = -Infinity, floor = Infinity;
    for (const w of [a, b]) for (let i = 0; i < SAMPLES; i++) {
      x += w[i * 3]; z += w[i * 3 + 2];
      top = Math.max(top, w[i * 3 + 1]); floor = Math.min(floor, w[i * 3 + 1]);
    }
    x /= 2 * SAMPLES; z /= 2 * SAMPLES;
    let reach = 0;
    for (const w of [a, b]) for (let i = 0; i < SAMPLES; i++) reach += Math.hypot(w[i * 3] - x, w[i * 3 + 2] - z);
    const u = this.material.uniforms;
    u.uAxis.value.set(x, z);
    u.uSpan.value = 1.35 * reach / (2 * SAMPLES);
    u.uTop.value = top;
    u.uFloor.value = floor;
    u.uGrainA.value = from.grain;
    u.uGrainB.value = to.grain;
    this.points.visible = true;
  }

  /** Follows the robots as they keep working: the leaving one until it is gone, the next as it forms. */
  follow(from: Surface | null, to: Surface | null) {
    if (from) this.place(from, "From");
    if (to) this.place(to, "To");
  }

  /** t: 0 at the start of the change, 1 at its end; pixels: streak width scale for the framing;
   *  width and height: the drawing buffer in device pixels. */
  update(t: number, time: number, pixels: number, width: number, height: number) {
    this.material.uniforms.uResolution.value.set(width, height);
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
