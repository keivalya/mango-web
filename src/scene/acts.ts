// What each robot of the opening frame does while it is on show, in its own place. Joints follow
// Mango's kinematic replay wherever the replay shows the job (a gait, a pick, a strike, a sort);
// robots whose replay drives across the floor keep their wheels turning while the world moves
// instead (terrain under the rover, air past the racer); the lamp looks out at you and, like the sun
// tracker, follows the cursor. Props (ink, kibble, water, bricks in flight) live in the robot's CAD
// frame, in mm.

import {
  BufferAttribute,
  CanvasTexture,
  Color,
  DodecahedronGeometry,
  DynamicDrawUsage,
  InstancedMesh,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  CircleGeometry,
  Object3D,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from "three";
import type { FleetRobot, Part } from "./fleet";
import { OVERLAY } from "./shadow";
import { Strokes } from "./strokes";

export type Cue = {
  /** Seconds since this robot began its act. */
  time: number;
  dt: number;
  /** The cursor as a point beside the robot (CAD mm), or null without a mouse in play. */
  pointer: Vector3 | null;
  /** The camera, in the robot's CAD frame. */
  eye: Vector3;
  /** The canvas in CSS pixels, for lines of constant width. */
  width: number;
  height: number;
};

export interface Act {
  update(cue: Cue): void;
  /** Props fade with the robot as it goes to vapour (1 seen, 0 gone). */
  fade(visible: number): void;
  reset(): void;
}

const deg = MathUtils.degToRad;
const up = new Vector3(0, 0, 1);
const tmpM = new Matrix4(), tmpM2 = new Matrix4(), tmpV = new Vector3(), tmpV2 = new Vector3();
const smooth = (x: number) => MathUtils.smoothstep(x, 0, 1);

let glowTexture: CanvasTexture | null = null;
/** A soft round glow, bright in the middle and gone at the edge. */
function glow(): CanvasTexture {
  if (glowTexture) return glowTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, "rgba(255,255,255,1)");
  r.addColorStop(0.35, "rgba(255,255,255,0.55)");
  r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  glowTexture = new CanvasTexture(c);
  glowTexture.colorSpace = SRGBColorSpace;
  return glowTexture;
}

/** A point of a part (CAD mm, at rest) where its joint chain carries it at the current angles, before
 *  the robot's pose is applied to the bones. */
function carried(robot: FleetRobot, part: Part, local: Vector3, out = new Vector3()): Vector3 {
  return part.chain < 0 ? out.copy(local) : out.copy(local).applyMatrix4(robot.chainMatrix(part.chain, tmpM2));
}

/** A joint that follows a target with a little life: ζ under 1 overshoots and settles. */
class Spring {
  v = 0;
  constructor(public x = 0) {}
  step(target: number, dt: number, w: number, z: number) {
    for (let i = 0, n = Math.ceil(dt / 0.008), h = dt / n; i < n; i++) {
      this.v += (w * w * (target - this.x) - 2 * z * w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

/** The replay at its own pace, from a chosen moment. */
function replayed(robot: FleetRobot, start: number, speed: number, more?: (cue: Cue, t: number) => void, props: { fade(v: number): void; reset?(): void } = { fade() {} }): Act {
  return {
    update(cue) {
      const t = start + cue.time * speed;
      robot.play(t);
      more?.(cue, t);
      robot.update();
    },
    fade: (v) => props.fade(v),
    reset: () => props.reset?.(),
  };
}

/** Which way a joint turns as the robot drives forward in its replay, and how fast (deg/s). */
function forward(robot: FleetRobot, joint: string): number {
  const v = robot.replay?.joints[joint];
  if (!v) return 0;
  const k = v.findIndex((x) => Math.abs(x - v[0]) > 1);
  return k < 0 ? 0 : Math.sign(v[k] - v[0]);
}

function link(robot: FleetRobot, joint: string) {
  for (const chain of robot.chains) for (const l of chain) if (l.j === joint) return { axis: new Vector3(...l.a).normalize(), origin: new Vector3(...l.o) };
  return null;
}

/** Area-weighted normal of a part's faces that look up: a panel's face, at rest. */
function facing(robot: FleetRobot, part: Part): Vector3 {
  const n = new Vector3(), a = new Vector3(), b = new Vector3(), c = new Vector3(), f = new Vector3();
  for (const mesh of robot.meshes) {
    const pos = mesh.geometry.getAttribute("position"), tag = mesh.geometry.getAttribute("_part"), index = mesh.geometry.getIndex()!;
    for (let i = 0; i < index.count; i += 3) {
      const i0 = index.getX(i);
      if (tag.getX(i0) !== part.index) continue;
      a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, index.getX(i + 1)); c.fromBufferAttribute(pos, index.getX(i + 2));
      f.copy(b.sub(a)).cross(c.sub(a));
      if (f.z > 0.3 * f.length()) n.add(f);
    }
  }
  return n.lengthSq() ? n.normalize() : up.clone();
}

/** Props that fade with the robot. */
function fader(materials: { opacity: number; transparent: boolean }[], strokes: Strokes[] = []) {
  const base = materials.map((m) => m.opacity);
  const strokeBase = strokes.map((s) => s.material.uniforms.uOpacity.value as number);
  return (v: number) => {
    materials.forEach((m, i) => { m.transparent = true; m.opacity = base[i] * v; });
    strokes.forEach((s, i) => { s.material.uniforms.uOpacity.value = strokeBase[i] * v; });
  };
}

/** Coordinate descent over a few joints, warm-started: cheap enough to run every frame. */
function solve(robot: FleetRobot, joints: string[], ranges: [number, number][], start: number[], cost: () => number): number[] {
  const x = start.slice();
  const set = () => joints.forEach((j, i) => { robot.angles[j] = x[i]; });
  set();
  let best = cost();
  for (const step of [6, 2, 0.6]) {
    for (let sweep = 0; sweep < 2; sweep++) {
      for (let i = 0; i < x.length; i++) {
        for (const d of [step, -step]) {
          const was = x[i];
          x[i] = MathUtils.clamp(was + d, ranges[i][0], ranges[i][1]);
          set();
          const c = cost();
          if (c < best) best = c;
          else x[i] = was;
        }
      }
    }
  }
  set();
  return x;
}

// --- The acts ---------------------------------------------------------------------------------

function quadruped(robot: FleetRobot): Act {
  return replayed(robot, 0, 1.15);
}

function sweep(robot: FleetRobot): Act {
  // Wheels on, brush spinning, and the floor's dust running in under the nozzle.
  const wheel = robot.part("left_wheel")!;
  const r = (wheel.box.max.z - wheel.box.min.z) / 2;
  const speed = 90; // mm/s of floor
  const dir = forward(robot, "left_axle");
  const front = robot.box.max.y, half = (robot.box.max.x - robot.box.min.x) / 2;
  const count = 46;
  const dust = new InstancedMesh(new CircleGeometry(1, 6), new MeshBasicMaterial({ color: new Color("#6f6a60"), transparent: true, opacity: 0.75, depthWrite: false }), count);
  dust.instanceMatrix.setUsage(DynamicDrawUsage);
  dust.renderOrder = 2;
  dust.layers.set(OVERLAY);
  robot.cad.add(dust);
  let seed = 3;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const specks = Array.from({ length: count }, () => ({ x: (rand() * 2 - 1) * half * 1.3, y: front + rand() * 120, s: 0.8 + rand() * 1.1 }));
  const o = new Object3D();
  return replayed(robot, 0, 1, (cue, t) => {
    robot.angles.left_axle = robot.angles.right_axle = dir * MathUtils.radToDeg((speed * cue.time) / r);
    robot.angles.brush_spin = robot.jointAt("brush_spin", t);
    specks.forEach((p, i) => {
      p.y -= speed * cue.dt;
      // The side brush and the airflow pull dust in toward the middle as it reaches the bumper.
      const near = MathUtils.clamp((front + 30 - p.y) / 40, 0, 1);
      p.x *= 1 - near * 3 * cue.dt;
      if (p.y < front - 25) { p.y = front + 90 + rand() * 40; p.x = (rand() * 2 - 1) * half * 1.3; }
      const shrink = 1 - MathUtils.clamp((front - p.y) / 25, 0, 1);
      o.position.set(p.x, p.y, 0.3);
      o.scale.setScalar(p.s * shrink * Math.min(1, (front + 130 - p.y) / 25));
      o.updateMatrix();
      dust.setMatrixAt(i, o.matrix);
    });
    dust.instanceMatrix.needsUpdate = true;
  }, { fade: fader([dust.material]) });
}

function scara(robot: FleetRobot): Act {
  // The pen writes the replay's tool path onto the paper while it is down.
  const tool = robot.replay?.tool ?? [];
  const paper = robot.part("paper");
  const z = (paper?.box.max.z ?? 0) + 0.25;
  const runs: Vector3[][] = [];
  const startIndex: number[] = [];
  tool.forEach(([x, y, down], i) => {
    if (!down) return;
    if (!i || !tool[i - 1][2]) { runs.push([]); startIndex.push(i); }
    runs[runs.length - 1].push(new Vector3(x, y, z));
  });
  const kept = runs.map((r, k) => ({ line: r, start: startIndex[k] })).filter((r) => r.line.length > 1);
  const ink = new Strokes(kept.map((r) => r.line), { color: "#22252b", width: 2.1, opacity: 0.92 });
  ink.renderOrder = 3;
  robot.cad.add(ink);
  const hz = robot.replay?.hz ?? 30, duration = robot.replay?.duration ?? 4;
  return replayed(robot, 0.2, 1.35, (cue, t) => {
    // Reveal the writing up to the pen: each run's segments in replay order, six indices each.
    const sample = (t % duration) * hz;
    let drawn = 0;
    for (const { line, start } of kept) drawn += Math.floor(MathUtils.clamp(sample - start, 0, line.length - 1)) * 6;
    ink.geometry.setDrawRange(0, drawn);
    ink.tick(cue.time, cue.width, cue.height);
  }, { fade: fader([], [ink]) });
}

function suntracker(robot: FleetRobot): Act {
  // The cursor is the sun: the panel turns to face it. Without a mouse, the replay's day.
  const panel = robot.part("panel")!;
  const normal = facing(robot, panel);
  const pan = new Spring(), tilt = new Spring();
  let aim = [0, 0];
  const centre = panel.centre.clone();
  return {
    update(cue) {
      const t = 0.2 + cue.time * 1.15;
      robot.play(t);
      if (cue.pointer) {
        const sun = tmpV2.copy(cue.pointer).sub(centre).normalize();
        sun.z = Math.max(sun.z, 0.12);
        sun.normalize();
        aim = solve(robot, ["pan", "tilt"], [[-75, 75], [-5, 60]], aim, () => {
          const m = robot.chainMatrix(panel.chain, tmpM);
          return -tmpV.copy(normal).transformDirection(m).dot(sun);
        });
        robot.angles.pan = pan.step(aim[0], cue.dt, 7, 0.8);
        robot.angles.tilt = tilt.step(aim[1], cue.dt, 7, 0.8);
      } else {
        pan.x = robot.angles.pan; tilt.x = robot.angles.tilt; aim = [pan.x, tilt.x];
      }
      robot.update();
    },
    fade() {},
    reset() { pan.x = tilt.x = pan.v = tilt.v = 0; aim = [0, 0]; },
  };
}

function fetch(robot: FleetRobot): Act {
  // The gate drops the ball between the spinning wheels; it leaves through the mouth toward you,
  // and the next ball drops into the hopper.
  const ball = robot.part("ball")!;
  const rest = ball.centre.clone();
  const gap = robot.part("disc_left")!.centre.clone().add(robot.part("disc_right")!.centre).multiplyScalar(0.5);
  const mouth = robot.part("bezel")!.centre.clone();
  mouth.z = gap.z;
  const out = mouth.clone().sub(gap).setZ(0).normalize();
  const m = new Matrix4();
  const spin = new Vector3(1, 0, 0);
  const r = (ball.box.max.z - ball.box.min.z) / 2;
  // Out of the mouth on a low arc, then a couple of bounces on the floor: height above the gap's
  // floor level s seconds after launch.
  const G = 2600, VZ = 300, RESTITUTION = 0.45;
  const flight = (s: number) => {
    let z0 = gap.z - r, vz = VZ, t = s;
    for (let bounce = 0; bounce < 4; bounce++) {
      // Time to reach the floor from z0 with vertical speed vz.
      const land = (vz + Math.sqrt(vz * vz + 2 * G * Math.max(0, z0))) / G;
      if (t < land) return r + z0 + vz * t - (G * t * t) / 2;
      t -= land;
      vz = (G * land - vz) * RESTITUTION;
      z0 = 0;
    }
    return r;
  };
  return replayed(robot, 0.9, 1.15, (_cue, t) => {
    const T = robot.replay?.duration ?? 4, k = t % T;
    const at = new Vector3();
    let scale = 1, turn = 0;
    if (k < 1.25) at.copy(rest);
    else if (k < 1.45) {
      // Down through the hopper, out of sight inside the body.
      const f = smooth((k - 1.25) / 0.2);
      at.copy(rest).setZ(MathUtils.lerp(rest.z, gap.z, f * f));
    } else if (k < 1.6) {
      // Along to the spinning wheels.
      const f = smooth((k - 1.45) / 0.15);
      at.lerpVectors(rest, gap, f).setZ(gap.z);
      turn = f * 4;
    } else if (k < 2.9) {
      // Out of the mouth toward you, bouncing away.
      const s = k - 1.6;
      at.copy(gap).addScaledVector(out, 460 * s * (1 - 0.2 * s)).setZ(flight(s));
      turn = 4 + s * 26;
      scale = 1 - smooth((s - 0.85) / 0.4);
    } else if (k < 3.1) scale = 0;
    else {
      // The next ball drops in and settles.
      const s = Math.min(1, (k - 3.1) / 0.45);
      const bounce = Math.abs(Math.cos(s * Math.PI * 1.5)) * (1 - s) ** 2;
      at.copy(rest).setZ(rest.z + 140 * bounce);
      scale = Math.min(1, (k - 3.1) / 0.12);
    }
    m.makeTranslation(at.x, at.y, at.z)
      .multiply(tmpM.makeRotationAxis(spin.copy(out).cross(up).normalize(), -turn))
      .multiply(tmpM2.makeScale(scale || 1e-4, scale || 1e-4, scale || 1e-4))
      .multiply(tmpM.makeTranslation(-rest.x, -rest.y, -rest.z));
    robot.overrides.set(ball.index, m);
  });
}

function lamp(robot: FleetRobot): Act {
  // A character more than a light, after research on expressive lamp motion: the head leads and the
  // body follows, attention is a look, quick bouncy motion is joy and a sudden jerk is fright. It
  // wakes as it forms, head bowed, rising as its light flickers on; looks about; notices you with a
  // nod; leans in, curious; and gives a happy bounce as it goes. With a mouse it
  // watches the cursor in glances, leans in to peer when the cursor comes close, flinches from a
  // sudden flick and nods when the cursor rests. It never rises above its height at rest, so it
  // stays clear of the headline: the elbow dips as the shade lifts.
  const diffuser = robot.part("diffuser")!, led = robot.part("led_module")!;
  const lightAt = diffuser.centre.clone();
  const lightDir = diffuser.centre.clone().sub(led.centre).normalize();
  const centre = robot.box.getCenter(new Vector3());
  const height = robot.box.max.z;
  // The head's outline, to keep its highest point no higher than the lamp stands at rest.
  const corners: Vector3[] = [];
  for (const id of ["shade_rim", "head_shell", "diffuser"]) {
    const b = robot.part(id)?.box;
    if (b) for (let k = 0; k < 8; k++) corners.push(new Vector3(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z));
  }
  const c = new Vector3();
  const highest = () => {
    const m = robot.chainMatrix(diffuser.chain, tmpM);
    return corners.reduce((h, k) => Math.max(h, c.copy(k).applyMatrix4(m).z), -Infinity);
  };
  // The base turns about one upright axis and the shoulder, elbow and head all pitch about parallel
  // ones, so the shade's angle is simply their sum: a gaze is solved directly for any posture.
  const links = robot.chains[diffuser.chain];
  const yawAt = new Vector3(...links[0].o), headAt = new Vector3(...links[links.length - 1].o);
  const arm = robot.chains.findIndex((l) => l.length === links.length - 1);
  const heading = Math.atan2(diffuser.centre.y - yawAt.y, diffuser.centre.x - yawAt.x);
  const restPitch = Math.atan2(lightDir.z, lightDir.y);
  const DEG = 180 / Math.PI;
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const p = new Vector3(), d = new Vector3();
  const gaze = (target: Vector3, shoulder: number, elbow: number) => {
    const yaw = MathUtils.clamp(wrap(Math.atan2(target.y - yawAt.y, target.x - yawAt.x) - heading) * DEG, -80, 80);
    robot.angles.yaw = yaw; robot.angles.shoulder = shoulder; robot.angles.elbow = elbow;
    const at = p.copy(headAt).applyMatrix4(robot.chainMatrix(arm, tmpM));
    const to = d.copy(target).sub(at);
    const ahead = -to.x * Math.sin(yaw / DEG) + to.y * Math.cos(yaw / DEG);
    return { yaw, head: MathUtils.clamp((Math.atan2(to.z, ahead) - restPitch) * DEG - shoulder - elbow, -120, 120) };
  };

  const shade = diffuser.box.getSize(new Vector3()).length();
  const soft = (color: string) => new MeshBasicMaterial({ color: new Color(color), map: glow(), transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const pool = new Mesh(new PlaneGeometry(2, 2), soft("#ffc65c"));
  const halo = new Mesh(new PlaneGeometry(1, 1), soft("#ffd27a"));
  pool.renderOrder = 2;
  halo.renderOrder = 3;
  pool.layers.set(OVERLAY);
  halo.layers.set(OVERLAY);
  robot.cad.add(pool, halo);
  let poolBase = 0, haloBase = 0, visible = 1;
  const show = () => {
    (pool.material as MeshBasicMaterial).opacity = poolBase * visible;
    (halo.material as MeshBasicMaterial).opacity = haloBase * visible;
  };

  const springs = { yaw: new Spring(), shoulder: new Spring(), elbow: new Spring(), head: new Spring() };
  const toward = new Vector3(), side = new Vector3(), look = new Vector3(), last = new Vector3(), world = new Vector3();
  const shadeNow = lightAt.clone();
  let fresh = true, hasLast = false, dip = 0;
  let now = 0, speed = 0, rest = 0, near = 0, startled = -9, nodded = -9;
  // A dip of the head and back, n times over the span: a nod.
  const nod = (s: number, n: number, span: number) => (s > 0 && s < span ? 0.5 - 0.5 * Math.cos((2 * Math.PI * n * s) / span) : 0);

  return {
    update(cue) {
      const t = cue.time, dt = Math.min(cue.dt, 0.05);
      now += dt;
      robot.play(0.4);
      // Toward you, flat, and across: the frame its looks are placed in.
      toward.copy(cue.eye).sub(centre).setZ(0).normalize();
      side.copy(toward).cross(up).normalize();
      const viewer = tmpV2.copy(centre).lerp(cue.eye, 0.6);

      // --- Waking, looking about, noticing you (the first second and a half) ---
      const awake = smooth((t - 0.1) / 0.85);
      const light = smooth((t - 0.3) / 0.3) * (t > 0.32 && t < 0.56 && Math.sin(t * 70) < -0.2 ? 0.35 : 1);
      const noticed = t >= 1.55;
      if (!noticed) {
        // At the desk in front of it while it sleeps, rising as it wakes; then a glance one way and the other.
        look.copy(centre).addScaledVector(toward, height * 0.7).setZ(MathUtils.lerp(-height * 0.4, height * 0.75, awake));
        const glance = smooth((t - 0.88) / 0.24) - 1.8 * smooth((t - 1.18) / 0.26);
        look.addScaledVector(side, glance * height * 0.6);
      }

      // --- The cursor: where it is, how fast it moves, whether it rests or comes close ---
      let cursor = false;
      if (cue.pointer) {
        cursor = true;
        if (hasLast && dt > 0) speed = MathUtils.lerp(speed, last.distanceTo(cue.pointer) / dt / height, 0.35);
        last.copy(cue.pointer);
        hasLast = true;
        rest = speed < 0.4 ? rest + dt : 0;
        near = MathUtils.lerp(near, cue.pointer.distanceTo(shadeNow) < height * 0.55 ? 1 : 0, 1 - Math.exp(-dt * 4));
        if (noticed && speed > 9 && now - startled > 1.6) startled = now;
        if (noticed && rest > 1.1 && now - nodded > 2.6 && now - startled > 1) nodded = now;
      } else {
        hasLast = false;
        speed = 0;
        near = MathUtils.lerp(near, 0, 1 - Math.exp(-dt * 4));
      }

      // --- Attention: you, or the cursor; the springs below carry the gaze smoothly to it ---
      if (noticed) {
        if (cursor) look.copy(cue.pointer!).lerp(cue.eye, 0.3);
        else look.copy(viewer);
      }

      // --- Moods ---
      const curious = cursor ? near : smooth((t - 2.12) / 0.35) * (1 - smooth((t - 2.78) / 0.3));
      const sStartle = now - startled;
      const fright = sStartle < 0 ? 0 : sStartle < 0.1 ? sStartle / 0.1 : Math.exp(-(sStartle - 0.1) * 3.2);
      const bounce = cursor ? 0 : nod(t - 2.75, 2, 0.8);
      const greet = nod(t - 1.6, 1, 0.55);
      const ack = nod(now - nodded, 1, 0.5);
      const breathe = Math.sin(now * 2.4);

      // Posture: slumped asleep, leaning in when curious; then the head aims the shade where it looks.
      const sleep = 1 - awake;
      const shoulder = 10 * sleep - 17 * curious;
      const elbow = -26 * sleep - 16 * curious;
      const aim = gaze(look, shoulder, elbow);
      const head = aim.head - 22 * sleep - 6 * curious;
      // Curious, it peers slowly from one side and then the other.
      aim.yaw += 6 * curious * Math.sin(now * 2.3);

      // The joints follow on well-damped springs: the head leads, the body follows a little behind.
      if (fresh) {
        springs.yaw.x = aim.yaw; springs.shoulder.x = shoulder; springs.elbow.x = elbow; springs.head.x = head;
        for (const s of Object.values(springs)) s.v = 0;
        fresh = false;
      }
      const jerk = 1 + 1.5 * fright;
      const angles = {
        yaw: springs.yaw.step(aim.yaw, dt, 5.5 * jerk, 0.85),
        shoulder: springs.shoulder.step(shoulder, dt, 5.5 * jerk, 0.85),
        elbow: springs.elbow.step(elbow, dt, 6 * jerk, 0.85),
        head: springs.head.step(head, dt, 9 * jerk, 0.72),
      };
      // Quick gestures on top: nods, a bob for joy, a flinch back with the head thrown up, breathing.
      angles.head += -15 * greet - 9 * ack + 24 * fright + 6 * bounce;
      angles.shoulder += 13 * fright + 0.8 * breathe * awake;
      angles.elbow += -11 * bounce;
      // Keep the head below its height at rest: dip the elbow and lift the head as much, so the gaze
      // holds. The least dip that does it, found by halving, eased in time so it never steps.
      Object.assign(robot.angles, angles);
      const over = (dip: number) => {
        robot.angles.elbow = angles.elbow - dip;
        robot.angles.head = angles.head + dip;
        return highest() > height + 1;
      };
      let need = 0;
      if (over(0)) {
        let lo = 0, hi = 40;
        for (let k = 0; k < 9; k++) { const mid = (lo + hi) / 2; if (over(mid)) lo = mid; else hi = mid; }
        need = hi;
      }
      dip = need > dip ? MathUtils.lerp(dip, need, 1 - Math.exp(-dt * 30)) : MathUtils.lerp(dip, need, 1 - Math.exp(-dt * 6));
      robot.angles.elbow = angles.elbow - dip;
      robot.angles.head = angles.head + dip;
      robot.update();

      // Its light: on as it wakes, bright with fright and joy, breathing softly; brightest seen straight on.
      const m = robot.chainMatrix(diffuser.chain, tmpM);
      p.copy(lightAt).applyMatrix4(m);
      d.copy(lightDir).transformDirection(m);
      shadeNow.copy(p);
      const glowing = light * (1 + 0.5 * fright + 0.25 * bounce + 0.15 * greet) * (1 + 0.05 * breathe);
      const toEye = tmpV.copy(cue.eye).sub(p).normalize();
      haloBase = 0.55 * glowing * MathUtils.smoothstep(d.dot(toEye), 0.55, 0.97);
      halo.position.copy(p).addScaledVector(d, shade * 0.2);
      halo.scale.setScalar(shade * 1.7);
      halo.lookAt(robot.cad.localToWorld(world.copy(cue.eye)));
      // Where the light falls on the desk, softer and fainter the further it travels.
      const s = d.z < -0.05 ? -p.z / d.z : Infinity;
      const close = 1 - MathUtils.smoothstep(s, height * 0.55, height * 1.25);
      if (close > 0) {
        const spot = tmpV.copy(p).addScaledVector(d, s);
        const spread = 34 + s * 0.3;
        pool.position.set(spot.x, spot.y, 0.4);
        pool.scale.set(spread / Math.max(0.55, -d.z), spread, 1);
        pool.rotation.z = Math.atan2(d.y, d.x);
        poolBase = 0.5 * close * glowing;
      } else poolBase = 0;
      show();
    },
    fade(v) { visible = v; show(); },
    reset() { shadeNow.copy(lightAt); fresh = true; dip = 0; hasLast = false; now = 0; speed = 0; rest = 0; near = 0; startled = -9; nodded = -9; },
  };
}

function rover(robot: FleetRobot): Act {
  // Rough ground runs under it; each rocker and bogie settles its three wheels onto the ground.
  const speed = 95; // mm/s
  const box = robot.box;
  const w = box.max.x - box.min.x + 70, l = box.max.y - box.min.y + 200;
  const nx = 40, ny = 90;
  const geometry = new PlaneGeometry(w, l, nx, ny);
  const colors = new Float32Array((nx + 1) * (ny + 1) * 4);
  geometry.setAttribute("color", new BufferAttribute(colors, 4));
  const ground = new Mesh(geometry, new MeshStandardMaterial({ vertexColors: true, transparent: true, roughness: 0.95, depthWrite: true }));
  ground.receiveShadow = true;
  ground.position.set((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, 0);
  ground.renderOrder = 1;
  ground.layers.set(OVERLAY);
  robot.cad.add(ground);
  const rocks: [number, number, number, number][] = []; // x, y, radius, height
  let seed = 5;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const sides = (["l", "r"] as const).map((s) => {
    const tyre = robot.part(`f${s}_tyre`)!;
    return { s, x: tyre.centre.x, r: (tyre.box.max.z - tyre.box.min.z) / 2 };
  });
  for (let i = 0; i < 16; i++) {
    const lane = sides[i % 2].x + (rand() - 0.5) * 22;
    rocks.push([i < 12 ? lane : (rand() - 0.5) * w * 0.8, rand() * l, 9 + rand() * 12, 5 + rand() * 9]);
  }
  const wrap = (y: number) => ((y % l) + l) % l;
  const height = (x: number, y: number) => {
    let h = 1.6 * (Math.sin((y / l) * Math.PI * 6 + x * 0.04) + 1);
    for (const [rx, ry, rr, rh] of rocks) {
      let dy = wrap(y) - ry;
      if (dy > l / 2) dy -= l; else if (dy < -l / 2) dy += l;
      const q = ((x - rx) ** 2 + dy ** 2) / (rr * rr);
      if (q < 1) h += rh * (1 - q) ** 2;
    }
    return h;
  };
  // Rocker and bogie joints and the wheels they carry, per side.
  const rig = sides.map(({ s, x, r }) => {
    const rocker = link(robot, `rocker_${s}_pivot`)!, bogie = link(robot, `bogie_${s}_pivot`)!;
    const wheel = (k: string) => link(robot, `${k}${s}_axle`)!.origin;
    const lift = (a: { axis: Vector3; origin: Vector3 }, p: Vector3) => tmpV.copy(a.axis).cross(tmpV2.copy(p).sub(a.origin)).z;
    const f = wheel("f"), m = wheel("m"), rr = wheel("r");
    return { s, x, r, f, m, rr, kf: lift(rocker, f), km: [lift(rocker, m), lift(bogie, m)], kr: [lift(rocker, rr), lift(bogie, rr)] };
  });
  const turn = forward(robot, "fl_axle");
  const pos = geometry.getAttribute("position");
  const soil = new Color("#b9a78a"), dark = new Color("#8f7e64"), stone = new Color("#a9a59c"), c = new Color();
  return {
    update(cue) {
      robot.play(cue.time * 0.9);
      const scroll = speed * cue.time;
      // The ground, moving back under the rover.
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i) + ground.position.x, y = pos.getY(i) + ground.position.y;
        const h = height(x, y + scroll);
        pos.setZ(i, h);
        const edge = Math.min(1, (w / 2 - Math.abs(pos.getX(i))) / 28) * Math.min(1, (l / 2 - Math.abs(pos.getY(i))) / 70);
        c.copy(dark).lerp(soil, MathUtils.clamp(h / 4, 0, 1)).lerp(stone, MathUtils.clamp((h - 6) / 6, 0, 1));
        colors.set([c.r, c.g, c.b, Math.max(0, edge)], i * 4);
      }
      pos.needsUpdate = true;
      geometry.getAttribute("color").needsUpdate = true;
      geometry.computeVertexNormals();
      // Each side: heave c, rocker a and bogie b (radians) put all three wheels on the ground.
      const heave: number[] = [];
      for (const q of rig) {
        const hf = height(q.x, q.f.y + scroll), hm = height(q.x, q.m.y + scroll), hr = height(q.x, q.rr.y + scroll);
        const A = [[1, q.kf, 0], [1, q.km[0], q.km[1]], [1, q.kr[0], q.kr[1]]], B = [hf, hm, hr];
        const det = (M: number[][]) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
        const D = det(A) || 1;
        const col = (k: number) => A.map((row, i) => row.map((v, j) => (j === k ? B[i] : v)));
        const [cc, a, b] = [det(col(0)) / D, det(col(1)) / D, det(col(2)) / D];
        heave.push(cc);
        robot.angles[`rocker_${q.s}_pivot`] = MathUtils.radToDeg(a);
        robot.angles[`bogie_${q.s}_pivot`] = MathUtils.radToDeg(b);
        for (const k of ["f", "m", "r"]) robot.angles[`${k}${q.s}_axle`] = turn * MathUtils.radToDeg(scroll / q.r);
      }
      const roll = -(heave[0] - heave[1]) / (rig[0].x - rig[1].x);
      robot.base.makeTranslation(0, 0, (heave[0] + heave[1]) / 2).multiply(tmpM.makeRotationY(roll));
      robot.angles.diff_pivot = 0;
      robot.update();
    },
    fade(v) { (ground.material as MeshStandardMaterial).opacity = v; },
    reset() { robot.base.identity(); },
  };
}

function musician(robot: FleetRobot): Act {
  // Mallets strike as the replay plays them; each struck bar dips and rings out in sound lines.
  const heads = [1, 2, 3, 4].map((k) => robot.part(`head_${k}`)!);
  const bars = robot.parts.filter((p) => p.id.startsWith("bar_"));
  const hz = robot.replay?.hz ?? 30, T = robot.replay?.duration ?? 4;
  // Strike times: where each head's height bottoms out, from the replay.
  const strikes: { t: number; head: number; bar: Part }[] = [];
  const zs = heads.map(() => [] as number[]);
  for (let k = 0; k <= T * hz; k++) {
    robot.play(k / hz);
    heads.forEach((h, i) => zs[i].push(carried(robot, h, h.centre, tmpV).z));
  }
  heads.forEach((h, i) => {
    // Every dip into the bottom third of the head's travel is a strike.
    const z = zs[i], lo = Math.min(...z), hi = Math.max(...z);
    for (let k = 1; k < z.length - 1; k++) {
      if (z[k] <= z[k - 1] && z[k] < z[k + 1] && z[k] < lo + 0.33 * (hi - lo)) {
        robot.play(k / hz);
        const at = carried(robot, h, h.centre, tmpV);
        const bar = bars.reduce((best, b) => (Math.abs(b.centre.x - at.x) < Math.abs(best.centre.x - at.x) ? b : best), bars[0]);
        strikes.push({ t: k / hz, head: i, bar });
      }
    }
  });
  // A pool of sound lines: arcs that rise and widen over the struck bar.
  const arc: Vector3[] = [];
  for (let i = 0; i <= 18; i++) { const a = deg(35 + (110 * i) / 18); arc.push(new Vector3(Math.cos(a), 0, Math.sin(a))); }
  const pool = Array.from({ length: 10 }, () => {
    const s = new Strokes([arc], { color: "#2f302d", width: 2.4, opacity: 0 });
    robot.cad.add(s);
    return { s, born: -9, bar: bars[0], ring: 0, o: 0 };
  });
  let next = 0, lastT = -1, visible = 1;
  const dips = new Map<Part, number>();
  const m = new Matrix4();
  return replayed(robot, 0.15, 1, (cue, t) => {
    const k = t % T, prev = lastT % T;
    for (const st of strikes) {
      const crossed = lastT >= 0 && (prev <= k ? st.t > prev && st.t <= k : st.t > prev || st.t <= k);
      if (!crossed) continue;
      dips.set(st.bar, cue.time);
      for (let r = 0; r < 2; r++) { const slot = pool[next++ % pool.length]; slot.born = cue.time + r * 0.12; slot.bar = st.bar; slot.ring = r; }
    }
    lastT = t;
    for (const [bar, at] of dips) {
      const s = cue.time - at;
      m.makeTranslation(0, 0, -1.4 * Math.exp(-s * 9) * Math.cos(s * 38));
      robot.overrides.set(bar.index, m.clone());
    }
    const face = tmpV2.copy(cue.eye).setZ(0).normalize();
    for (const slot of pool) {
      const s = cue.time - slot.born;
      const live = s >= 0 && s < 0.8;
      slot.s.visible = live;
      if (!live) continue;
      const top = slot.bar.box.max.z;
      slot.s.position.set(slot.bar.centre.x, slot.bar.centre.y, top + 12 + 30 * s);
      slot.s.scale.setScalar(14 + 58 * s);
      slot.s.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), face);
      slot.o = 0.85 * (1 - s / 0.8);
      slot.s.tick(cue.time, cue.width, cue.height, slot.o * visible);
    }
  }, { fade: (v) => { visible = v; for (const slot of pool) slot.s.material.uniforms.uOpacity.value = slot.o * v; } });
}

function balancer(robot: FleetRobot): Act {
  // Rolling back and forth on the spot, leaning into each change of speed as a balancer must.
  const axle = link(robot, "left_axle")!;
  const tyre = robot.part("left_tyre")!;
  const r = (tyre.box.max.z - tyre.box.min.z) / 2;
  const pitch = new Spring();
  // Which way a turn about the axle line tips the top forward (+Y).
  const top = new Vector3(0, axle.origin.y, robot.box.max.z);
  const lean = Math.sign(tmpV.copy(new Vector3(1, 0, 0)).cross(top.clone().sub(axle.origin)).y) || 1;
  const side = new Vector3(1, 0, 0);
  return replayed(robot, 0, 1.1, (cue, t) => {
    const h = 0.04;
    const x = (q: number) => deg(robot.jointAt("left_axle", q)) * r * forward(robot, "left_axle");
    const accel = (x(t + h) - 2 * x(t) + x(t - h)) / (h * h); // mm/s²
    // Never quite still: a small, slow hunt for balance on top of leaning into each change of speed.
    const hunt = 0.055 * Math.sin(cue.time * 2.3) + 0.025 * Math.sin(cue.time * 5.1 + 1.3);
    const target = MathUtils.clamp(-accel / 9810, -0.16, 0.16) * 3.2 + hunt;
    const p = pitch.step(target, cue.dt, 7, 0.55);
    robot.base.makeTranslation(axle.origin.x, axle.origin.y, axle.origin.z)
      .multiply(tmpM.makeRotationAxis(side, lean * p))
      .multiply(tmpM2.makeTranslation(-axle.origin.x, -axle.origin.y, -axle.origin.z));
  }, { fade() {}, reset() { robot.base.identity(); } });
}

function sorter(robot: FleetRobot): Act {
  // Each time the gate opens, a brick falls through the tube onto the chute, slides off where the
  // chute points and lands in its bin. Bricks wait out of sight in the hopper.
  const bricks = robot.parts.filter((p) => p.id.startsWith("brick_"));
  const chute = robot.part("chute")!;
  const gate = robot.part("gate")!;
  const hopper = robot.part("hopper")!;
  const axis = link(robot, "chute_turn")!;
  const T = robot.replay?.duration ?? 3.8, hz = robot.replay?.hz ?? 30;
  // Gate openings, from the replay.
  const g = robot.replay?.joints.gate_swing ?? [];
  const opens: number[] = [];
  for (let k = 1; k < g.length; k++) if (Math.abs(g[k]) > 40 && Math.abs(g[k - 1]) <= 40) opens.push(k / hz);
  // The chute's top and lip at rest, turned about its axis at any moment.
  const topAt = axis.origin.clone().setZ(chute.box.max.z);
  const pointing = chute.centre.clone().sub(axis.origin).setZ(0).normalize();
  const reach = Math.max(...[chute.box.min.x, chute.box.max.x].flatMap((x) => [chute.box.min.y, chute.box.max.y].map((y) => Math.hypot(x - axis.origin.x, y - axis.origin.y))));
  const lipAt = axis.origin.clone().addScaledVector(pointing, reach * 0.9).setZ(chute.box.min.z + 4);
  const turned = (p: Vector3, t: number, out: Vector3) => {
    const a = deg(robot.jointAt("chute_turn", t));
    return out.copy(p).sub(axis.origin).applyAxisAngle(axis.axis, a).add(axis.origin);
  };
  // Which brick each opening sends: the unsent one whose bin lies where the chute points.
  const plan = opens.map((t) => {
    const lip = turned(lipAt, t + 0.3, new Vector3());
    return { t, lip };
  });
  const used = new Set<Part>();
  const sends = plan.map(({ t, lip }) => {
    const brick = bricks.filter((b) => !used.has(b)).reduce((best, b) => (b.centre.distanceTo(lip) < best.centre.distanceTo(lip) ? b : best));
    used.add(brick);
    return { t, brick };
  });
  const wait = hopper.centre.clone().setZ(hopper.box.min.z + 8);
  const m = new Matrix4();
  return replayed(robot, 0, 1.3, (_cue, t) => {
    const k = t % T;
    for (const brick of bricks) {
      const send = sends.find((s) => s.brick === brick);
      const at = new Vector3();
      let spin = 0, scale = 1;
      if (!send) { at.copy(brick.centre); }
      else {
        const s = k - send.t;
        const gateAt = gate.centre.clone().setZ(gate.box.min.z - 6);
        if (s < 0) { at.copy(wait); scale = 0.001; }
        else if (s < 0.12) at.lerpVectors(wait, gateAt, s / 0.12);
        else if (s < 0.3) { const f = (s - 0.12) / 0.18; at.lerpVectors(gateAt, turned(topAt, k, tmpV), f * f); spin = f * 2; }
        else if (s < 0.55) { const f = smooth((s - 0.3) / 0.25); at.lerpVectors(turned(topAt, k, tmpV), turned(lipAt, k, tmpV2), f); spin = 2 + f * 2; }
        else if (s < 0.78) { const f = (s - 0.55) / 0.23; const lip = turned(lipAt, send.t + 0.55, tmpV2); at.lerpVectors(lip, brick.centre, f).setZ(MathUtils.lerp(lip.z, brick.centre.z, f * f)); spin = 4 + f * 3; }
        else at.copy(brick.centre);
        if (k > T - 0.3) scale = Math.max(0.001, (T - k) / 0.3);
      }
      m.makeTranslation(at.x, at.y, at.z)
        .multiply(tmpM.makeRotationAxis(tmpV.set(0.3, 1, 0.2).normalize(), spin))
        .multiply(tmpM2.makeScale(scale, scale, scale))
        .multiply(tmpM.makeTranslation(-brick.centre.x, -brick.centre.y, -brick.centre.z));
      robot.overrides.set(brick.index, m.clone());
    }
  });
}

function butler(robot: FleetRobot): Act {
  // Wheels turning under a steady tray, and the tea still steaming.
  const cup = robot.part("cup")!;
  const tyre = robot.part("left_tyre")!;
  const r = (tyre.box.max.z - tyre.box.min.z) / 2;
  const dir = forward(robot, "left_axle");
  const lines: Vector3[][] = [];
  for (let i = 0; i < 3; i++) {
    const x = cup.centre.x + (i - 1) * 9, y = cup.centre.y + (i - 1) * 3;
    lines.push(Array.from({ length: 16 }, (_, k) => new Vector3(x, y, cup.box.max.z + 5 + k * 4.6)));
  }
  const steam = new Strokes(lines, { color: "#8d8778", width: 2.4, opacity: 0.38, dash: 0.55, speed: 0.55, sway: 5, swayFreq: 8 }, [0, 0.37, 0.71]);
  robot.cad.add(steam);
  return replayed(robot, 0, 1, (cue) => {
    robot.angles.left_axle = robot.angles.right_axle = dir * MathUtils.radToDeg((70 * cue.time) / r);
    steam.tick(cue.time, cue.width, cue.height);
  }, { fade: fader([], [steam]) });
}

function gardener(robot: FleetRobot): Act {
  // The arm tips the nozzle over the plants and water falls, splashing where it lands.
  const tip = robot.part("nozzle_tip")!, head = robot.part("nozzle_head")!;
  const count = 90;
  const drops = new InstancedMesh(
    new SphereGeometry(1.7, 8, 6),
    new MeshPhysicalMaterial({ color: new Color("#9fd2f2"), roughness: 0.05, clearcoat: 1, transparent: true, opacity: 0.85 }),
    count,
  );
  drops.instanceMatrix.setUsage(DynamicDrawUsage);
  drops.layers.set(OVERLAY);
  robot.cad.add(drops);
  const live = Array.from({ length: count }, () => ({ p: new Vector3(), v: new Vector3(), on: false }));
  const ring: Vector3[] = Array.from({ length: 25 }, (_, i) => new Vector3(Math.cos((i / 24) * Math.PI * 2), Math.sin((i / 24) * Math.PI * 2), 0));
  const splashes = Array.from({ length: 8 }, () => { const s = new Strokes([ring], { color: "#5f9fc8", width: 1.4, opacity: 0 }); robot.cad.add(s); return { s, born: -9, o: 0 }; });
  let n = 0, owed = 0, splash = 0, visible = 1;
  const o = new Object3D();
  let seed = 9;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  return replayed(robot, 1.0, 1.15, (cue) => {
    const at = carried(robot, tip, tip.centre, new Vector3());
    const dir = at.clone().sub(carried(robot, head, head.centre, tmpV)).normalize();
    if (dir.z < -0.35) owed += cue.dt * 55;
    while (owed >= 1) {
      owed--;
      const d = live[n++ % count];
      d.on = true;
      d.p.copy(at);
      d.v.copy(dir).multiplyScalar(160 + rand() * 60).add(tmpV.set(rand() - 0.5, rand() - 0.5, 0).multiplyScalar(40));
    }
    live.forEach((d, i) => {
      if (d.on) {
        d.v.z -= 2600 * cue.dt;
        d.p.addScaledVector(d.v, cue.dt);
        if (d.p.z < 0.5) {
          d.on = false;
          const s = splashes[splash++ % splashes.length];
          s.born = cue.time;
          s.s.position.set(d.p.x, d.p.y, 0.4);
        }
      }
      o.position.copy(d.p);
      o.scale.setScalar(d.on ? 1 : 0);
      o.updateMatrix();
      drops.setMatrixAt(i, o.matrix);
    });
    drops.instanceMatrix.needsUpdate = true;
    for (const s of splashes) {
      const age = cue.time - s.born;
      s.s.visible = age < 0.45;
      if (!s.s.visible) continue;
      s.s.scale.setScalar(2 + age * 22);
      s.o = 0.6 * (1 - age / 0.45);
      s.s.tick(cue.time, cue.width, cue.height, s.o * visible);
    }
  }, {
    fade: (v) => {
      visible = v;
      (drops.material as MeshPhysicalMaterial).opacity = 0.85 * v;
      for (const s of splashes) s.s.material.uniforms.uOpacity.value = s.o * v;
    },
    reset: () => { live.forEach((d) => { d.on = false; }); },
  });
}

function arm(robot: FleetRobot): Act {
  // Brisk enough that the cube is set down before the arm goes to vapour.
  return replayed(robot, 0.05, 1.45);
}

function racer(robot: FleetRobot): Act {
  // Wheels a blur, a fine shiver, and the air splitting round the nose and streaming past.
  const box = robot.box;
  const half = (box.max.x - box.min.x) / 2, top = box.max.z, nose = box.max.y, tail = box.min.y;
  let seed = 21;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const lines: Vector3[][] = [], lanes: number[] = [];
  for (let i = 0; i < 16; i++) {
    const over = i >= 12;
    const s = i % 2 ? 1 : -1;
    const x1 = over ? (rand() - 0.5) * half * 1.2 : s * (half + 4 + rand() * 20);
    const z1 = over ? top + 5 + rand() * 9 : 3 + rand() * (top + 6);
    const x0 = over ? x1 * 0.5 : s * rand() * half * 0.5;
    const z0 = over ? z1 - 7 : Math.min(z1, 3 + rand() * 9);
    const pts: Vector3[] = [];
    for (let k = 0; k <= 30; k++) {
      const y = nose + 90 - (k / 30) * (nose + 90 - (tail - 170));
      const f = 1 - MathUtils.smoothstep(y, nose - 15, nose + 45); // 0 ahead of the nose, 1 beside the car
      const g = 1 - f;
      pts.push(new Vector3(MathUtils.lerp(x0, x1, 1 - g * g), y, MathUtils.lerp(z0, z1, f)));
    }
    lines.push(pts);
    lanes.push(rand());
  }
  const air = new Strokes(lines, { color: "#3b3c39", width: 1.7, opacity: 0.55, dash: 0.24, speed: 1.9 }, lanes);
  robot.cad.add(air);
  return replayed(robot, 0, 1.3, (cue) => {
    robot.base.makeTranslation(0, 0, 0.35 * Math.sin(cue.time * 97) * Math.sin(cue.time * 13)).multiply(tmpM.makeRotationX(0.004 * Math.sin(cue.time * 61)));
    air.tick(cue.time, cue.width, cue.height);
  }, { fade: fader([], [air]), reset: () => robot.base.identity() });
}

function feeder(robot: FleetRobot): Act {
  // The flap opens, the auger turns, and kibble rattles down into the bowl and piles up.
  const flap = robot.part("flap")!, bowl = robot.part("bowl")!;
  const count = 70;
  const kibble = new InstancedMesh(new DodecahedronGeometry(2.7), new MeshStandardMaterial({ color: new Color("#8a5a2e"), roughness: 0.78, transparent: true, opacity: 1 }), count);
  kibble.instanceMatrix.setUsage(DynamicDrawUsage);
  kibble.castShadow = true;
  robot.cad.add(kibble);
  const from = flap.centre.clone().setZ(flap.box.min.z + 2);
  const floor = bowl.box.min.z + 4, radius = (bowl.box.max.x - bowl.box.min.x) * 0.24;
  let seed = 13;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const bits = Array.from({ length: count }, () => ({ p: new Vector3(), v: new Vector3(), land: 0, on: false, done: false, r: new Quaternion() }));
  let n = 0, owed = 0, piled = 0;
  const o = new Object3D();
  return replayed(robot, 0.5, 1.2, (cue, t) => {
    const T = robot.replay?.duration ?? 3.7, k = t % T;
    const pouring = Math.abs(robot.angles.flap_swing ?? 0) > 50 && k > 0.6 && k < 3.3;
    if (pouring) owed += cue.dt * 16;
    while (owed >= 1 && n < count) {
      owed--;
      const b = bits[n++];
      b.on = true; b.done = false;
      b.p.copy(from).add(tmpV.set((rand() - 0.5) * 8, (rand() - 0.5) * 4, 0));
      b.v.set((rand() - 0.5) * 30, bowl.centre.y > from.y ? 25 : -25, -20);
      const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * radius;
      b.land = floor + Math.min(14, piled++ * 0.55);
      b.v.x += (bowl.centre.x + Math.cos(a) * d - b.p.x) * 3;
      b.v.y += (bowl.centre.y + Math.sin(a) * d - b.p.y) * 3;
      b.r.setFromAxisAngle(tmpV.set(rand(), rand(), rand()).normalize(), rand() * 6);
    }
    bits.forEach((b, i) => {
      if (b.on && !b.done) {
        b.v.z -= 2400 * cue.dt;
        b.p.addScaledVector(b.v, cue.dt);
        if (b.p.z <= b.land) { b.p.z = b.land; b.done = true; }
      }
      o.position.copy(b.p);
      o.quaternion.copy(b.r);
      o.scale.setScalar(b.on ? (k > T - 0.25 ? Math.max(0, (T - k) / 0.25) : 1) : 0);
      o.updateMatrix();
      kibble.setMatrixAt(i, o.matrix);
    });
    kibble.instanceMatrix.needsUpdate = true;
    if (k < 0.2 && n > 0 && piled > 0) { bits.forEach((b) => { b.on = false; }); n = 0; piled = 0; }
  }, {
    fade: fader([kibble.material as MeshStandardMaterial]),
    reset: () => { bits.forEach((b) => { b.on = false; }); n = 0; piled = 0; },
  });
}

/** How long each robot is seen (s), from the moment it starts to form until it is gone: long enough
 *  to show its job once, cleanly. It keeps working all that time, through both changes. */
export const STAY: Record<string, number> = {
  doodle: 3.0, quadruped: 3.0, sweep: 3.0, scara: 3.5, suntracker: 3.0, fetch: 3.3, lamp: 3.5, rover: 3.0,
  musician: 3.2, balancer: 3.0, sorter: 3.5, butler: 3.0, gardener: 3.2, arm: 3.5, racer: 3.0, feeder: 3.3,
};

const ACTS: Record<string, (robot: FleetRobot) => Act> = {
  quadruped, sweep, scara, suntracker, fetch, lamp, rover, musician, balancer, sorter, butler, gardener, arm, racer, feeder,
};

/** The act for a robot, or its replay as it stands. */
export function actFor(robot: FleetRobot): Act {
  return (ACTS[robot.slug] ?? ((r: FleetRobot) => replayed(r, 0, 1)))(robot);
}

