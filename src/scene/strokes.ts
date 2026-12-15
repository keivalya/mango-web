// Cartoon lines drawn into the scene: air streaming past a racer, sound leaving a bar, steam over a
// cup. Each line is a ribbon of constant width on screen, built from a polyline in its parent's
// frame; a dash can run along it, and it can sway.

import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, ShaderMaterial, Vector2, Vector3 } from "three";
import { OVERLAY } from "./shadow";

const vertex = /* glsl */ `
uniform vec2 uResolution;
uniform float uWidth, uTime, uSway, uSwayFreq;
attribute vec3 aPrev, aNext;
attribute float aSide, aU, aLane;
varying float vU, vLane;
vec3 sway(vec3 p, float u) {
  return p + vec3(sin(u * uSwayFreq - uTime * 3.1 + aLane * 6.28), 0.0, cos(u * uSwayFreq * 0.7 - uTime * 2.3 + aLane * 4.0)) * uSway * u;
}
void main() {
  vU = aU; vLane = aLane;
  vec4 c = projectionMatrix * modelViewMatrix * vec4(sway(position, aU), 1.0);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(sway(aPrev, aU), 1.0);
  vec4 n = projectionMatrix * modelViewMatrix * vec4(sway(aNext, aU), 1.0);
  vec2 dir = normalize((n.xy / n.w - p.xy / p.w) * uResolution + 1e-6);
  vec2 normal = vec2(-dir.y, dir.x);
  c.xy += normal * aSide * uWidth * 2.0 / uResolution * c.w; // uWidth pixels each side
  gl_Position = c;
}
`;

const fragment = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity, uTime, uSpeed, uDash;
varying float vU, vLane;
void main() {
  float a = smoothstep(0.0, 0.08, vU) * (1.0 - smoothstep(0.92, 1.0, vU));
  if (uDash < 1.0) {
    // A dash of length uDash travels along the line, one per lane at its own phase.
    float head = fract(uTime * uSpeed + vLane);
    float d = head - vU;
    if (d < 0.0) d += 1.0;
    a = d < uDash ? (1.0 - d / uDash) : 0.0;
    a *= smoothstep(0.0, 0.05, vU) * (1.0 - smoothstep(0.95, 1.0, vU));
  }
  if (a * uOpacity < 0.004) discard;
  gl_FragColor = vec4(uColor, a * uOpacity);
  #include <colorspace_fragment>
}
`;

export type StrokeStyle = { color?: string; width?: number; opacity?: number; dash?: number; speed?: number; sway?: number; swayFreq?: number };

/** Ribbons along polylines. Each line has a lane value that offsets its dash. */
export class Strokes extends Mesh<BufferGeometry, ShaderMaterial> {
  constructor(lines: Vector3[][], style: StrokeStyle = {}, lanes?: number[]) {
    const pos: number[] = [], prev: number[] = [], next: number[] = [], side: number[] = [], u: number[] = [], lane: number[] = [];
    const index: number[] = [];
    let base = 0;
    lines.forEach((line, k) => {
      const n = line.length;
      let total = 0;
      const along = [0];
      for (let i = 1; i < n; i++) along.push((total += line[i].distanceTo(line[i - 1])));
      for (let i = 0; i < n; i++) {
        const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)];
        for (const sgn of [-1, 1]) {
          pos.push(line[i].x, line[i].y, line[i].z);
          prev.push(a.x, a.y, a.z);
          next.push(b.x, b.y, b.z);
          side.push(sgn);
          u.push(total ? along[i] / total : 0);
          lane.push(lanes?.[k] ?? k * 0.618);
        }
        if (i < n - 1) index.push(base + i * 2, base + i * 2 + 1, base + i * 2 + 2, base + i * 2 + 1, base + i * 2 + 3, base + i * 2 + 2);
      }
      base += n * 2;
    });
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute("aPrev", new BufferAttribute(new Float32Array(prev), 3));
    g.setAttribute("aNext", new BufferAttribute(new Float32Array(next), 3));
    g.setAttribute("aSide", new BufferAttribute(new Float32Array(side), 1));
    g.setAttribute("aU", new BufferAttribute(new Float32Array(u), 1));
    g.setAttribute("aLane", new BufferAttribute(new Float32Array(lane), 1));
    g.setIndex(index);
    const m = new ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: {
        uResolution: { value: new Vector2(1440, 900) },
        uWidth: { value: (style.width ?? 1.6) / 2 },
        uTime: { value: 0 },
        uColor: { value: new Color(style.color ?? "#2a2b29") },
        uOpacity: { value: style.opacity ?? 0.6 },
        uDash: { value: style.dash ?? 1 },
        uSpeed: { value: style.speed ?? 1 },
        uSway: { value: style.sway ?? 0 },
        uSwayFreq: { value: style.swayFreq ?? 6 },
      },
      transparent: true,
      depthWrite: false,
      side: DoubleSide, // a ribbon winds either way, depending on which way its line runs on screen
    });
    super(g, m);
    this.frustumCulled = false;
    this.layers.set(OVERLAY);
    this.renderOrder = 5;
  }

  /** Time drives the dashes and the sway; the size of the drawing buffer keeps the width in pixels. */
  tick(time: number, width: number, height: number, opacity?: number) {
    const u = this.material.uniforms;
    u.uTime.value = time;
    u.uResolution.value.set(width, height);
    if (opacity !== undefined) u.uOpacity.value = opacity;
  }
}
