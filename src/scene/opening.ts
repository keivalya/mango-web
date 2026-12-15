// The opening frame: robot after robot, each from its own one-line request. Doodle comes first and
// last. Each robot does its job on the spot, goes to vapour and whirls into the next while the
// request is erased and the next one typed. A robot works from the moment it starts to form until
// it is gone, so nothing pauses for a change. A click opens the robot on show into its parts.
// Scrolling into the story brings Doodle back.

import { MathUtils, Plane, Raycaster, Vector2, Vector3, type Mesh, type Object3D, type PerspectiveCamera, type Scene, type WebGLRenderer } from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { actFor, STAY, type Act } from "./acts";
import { fleetMaterials, loadRobot, type FleetEntry, type FleetRobot, type OpeningView, type Surface } from "./fleet";
import { DISSOLVE } from "./materials";
import { ARRIVE, LEAVE, Vapour } from "./vapour";

export const CHANGE = 1.6, CHANGE_FAST = 0.8; // seconds

/** A robot's act clock starts as it begins to form (`start`, ms); it is whole for `hold` seconds. */
type Slot = { word: string; robot: FleetRobot | null; act: Act | null; loading: boolean; failed: boolean; start: number; hold: number };

export type OpeningOptions = {
  scene: Scene;
  renderer: WebGLRenderer;
  camera: PerspectiveCamera;
  loader: GLTFLoader;
  /** Doodle: its root in the scene, its surface for the vapour, its meshes for picking. */
  doodle: { root: Object3D; surface: () => Surface; meshes: Mesh[] };
  view: () => OpeningView;
  fleet?: { base: string; robots: FleetEntry[] };
  cycling: boolean;
  invalidate: () => void;
};

export type Frame = {
  /** The story has begun: Doodle's turn. */
  leave: boolean;
  /** The visitor is inspecting: hold the robot on show. */
  busy: boolean;
  /** The cursor in normalised device coordinates, or null without a mouse in play. */
  pointer: Vector2 | null;
  /** The canvas in CSS pixels. */
  width: number;
  height: number;
};

export function createOpening(o: OpeningOptions) {
  const entries = o.fleet?.robots ?? [];
  const material = fleetMaterials();
  // Seen for its stay, of which forming and going to vapour take part of a change each.
  const hold = (slug: string) => (STAY[slug] ?? 3.2) - (LEAVE + 1 - ARRIVE) * CHANGE;
  const slots: Slot[] = [
    { word: "draws.", robot: null, act: null, loading: false, failed: false, start: 0, hold: hold("doodle") },
    ...entries.map((e) => ({ word: e.word, robot: null, act: null, loading: false, failed: false, start: 0, hold: hold(e.slug) })),
  ];
  let cycling = o.cycling && entries.length > 0;
  const vapour = new Vapour();
  o.scene.add(vapour.points);
  const state = {
    idx: 0, next: 1, from: 0,
    phase: "hold" as "hold" | "change",
    t0: performance.now(), fast: false,
    timer: 0, chars: slots[0].word.length,
    open: 0, opening: 0, // the exploded view of a robot other than Doodle: target and now
    visible: 1, // how much of the robot on show is solid, for the shadows
    doodle: 1, // how much of Doodle is solid
    pending: false, // a click as the next robot forms: open it once it has
    away: false, // the story has begun
  };

  function ensure(i: number) {
    const slot = slots[i];
    if (i === 0 || !o.fleet || slot.robot || slot.loading || slot.failed) return;
    slot.loading = true;
    loadRobot(o.loader, `${o.fleet.base}${entries[i - 1].slug}.glb`, entries[i - 1], material, o.view())
      .then((robot) => {
        slot.robot = robot;
        slot.act = actFor(robot);
        o.scene.add(robot.root);
        // Compile its surfaces now, so its turn starts without a hitch.
        robot.root.visible = true;
        o.renderer.compile(o.scene, o.camera);
        robot.root.visible = false;
        o.invalidate();
      })
      .catch((error) => { slot.failed = true; console.warn(`Mango: skipped ${entries[i - 1].slug}.`, error); o.invalidate(); })
      .finally(() => { slot.loading = false; });
  }

  function surfaceOf(i: number): Surface {
    return i === 0 ? o.doodle.surface() : slots[i].robot!.surface;
  }
  function show(i: number, on: boolean) {
    if (i === 0) o.doodle.root.visible = on;
    else if (slots[i].robot) slots[i].robot!.root.visible = on;
  }
  function only(i: number) {
    slots.forEach((_, k) => show(k, k === i));
  }

  // The cursor as a point beside the robot: on the upright plane through the robot facing the camera.
  const ray = new Raycaster(), plane = new Plane(), hit = new Vector3(), facing = new Vector3();
  function pointerIn(robot: FleetRobot, ndc: Vector2 | null): Vector3 | null {
    if (!ndc) return null;
    ray.setFromCamera(ndc, o.camera);
    facing.copy(o.camera.position).setY(0).normalize();
    plane.setFromNormalAndCoplanarPoint(facing, new Vector3(0, 0, 0));
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    return robot.cad.worldToLocal(hit.clone());
  }

  function act(i: number, now: number, f: Frame, dt: number, time?: number) {
    const robot = slots[i].robot, a = slots[i].act;
    if (!robot || !a) return;
    robot.explode = i === state.idx ? state.opening : 0;
    a.update({
      time: time ?? Math.max(0, (now - slots[i].start) / 1000),
      dt,
      pointer: pointerIn(robot, f.pointer),
      eye: robot.cad.worldToLocal(o.camera.position.clone()),
      width: f.width,
      height: f.height,
    });
  }

  function begin(next: number, now: number, f: Frame, fast: boolean) {
    state.from = state.idx;
    state.next = next;
    state.phase = "change";
    state.t0 = now;
    state.fast = fast;
    // The next robot's job starts as it begins to form; until then it stands as it will start.
    slots[next].start = now + ARRIVE * (fast ? CHANGE_FAST : CHANGE) * 1000;
    if (next !== 0) { slots[next].act!.reset(); act(next, now, f, 0, 0); }
    vapour.start(surfaceOf(state.from), surfaceOf(next));
  }

  /** Advances the opening frame; true while anything in it moves. */
  function tick(now: number, dt: number, f: Frame): boolean {
    if (!cycling) return false;
    window.clearTimeout(state.timer);
    // Back at the top after the story (the scene may have slept meanwhile): the hold starts afresh.
    if (f.leave) state.away = true;
    else if (state.away) {
      state.away = false;
      if (state.phase === "hold") state.t0 = now;
    }
    const t = (now - state.t0) / 1000;
    let moving = false;

    // The exploded view of a robot other than Doodle.
    if (state.idx === 0 || f.leave) state.open = 0;
    const was = state.opening;
    state.opening = MathUtils.damp(state.opening, state.open, state.open > state.opening ? 2.6 : 3.4, dt);
    if (Math.abs(state.opening - state.open) < 1e-3) state.opening = state.open;
    if (state.opening !== was) moving = true;
    // While open, its act holds still.
    if (state.open > 0 || state.opening > 0) slots[state.idx].start += dt * 1000;

    if (state.phase === "hold") {
      const length = slots[state.idx].word.length;
      state.chars = length;
      state.visible = 1;
      state.doodle = state.idx === 0 ? 1 : 0;
      DISSOLVE.amount.value = 0;
      if (f.leave) {
        // Straight to vapour, open or not: the cloud leaves the robot as it stands.
        if (state.idx !== 0) begin(0, now, f, true);
        else state.t0 = now; // back at the top, Doodle holds first
      } else if (!f.busy && state.open === 0 && state.opening === 0 && t >= slots[state.idx].hold) {
        // Skip any robot that failed to load; one still on its way wakes the scene when it lands.
        for (let n = slots.length; slots[state.next].failed && n > 0; n--) state.next = (state.next + 1) % slots.length;
        if (state.next === state.idx) cycling = false; // nothing else to show
        else {
          ensure(state.next);
          if (state.next === 0 || slots[state.next].robot) begin(state.next, now, f, false);
        }
      }
    }

    if (state.phase === "change") {
      const span = state.fast ? CHANGE_FAST : CHANGE;
      const u = Math.min(1, (now - state.t0) / 1000 / span);
      const leaving = u < LEAVE, arriving = u >= ARRIVE;
      only(-1);
      if (leaving) show(state.from, true);
      if (arriving) show(state.next, true);
      DISSOLVE.amount.value = leaving ? u / LEAVE : arriving ? 1 - (u - ARRIVE) / (1 - ARRIVE) : 1;
      DISSOLVE.scale.value = surfaceOf(leaving ? state.from : state.next).grain;
      state.visible = 1 - DISSOLVE.amount.value;
      state.doodle = (state.from === 0 && leaving) || (state.next === 0 && arriving) ? state.visible : 0;
      if (state.from !== 0) slots[state.from].act?.fade(leaving ? 1 - u / LEAVE : 0);
      if (state.next !== 0) slots[state.next].act?.fade(arriving ? (u - ARRIVE) / (1 - ARRIVE) : 0);
      // Both keep working: the leaving robot until it is gone, the next as it forms; the cloud's
      // points follow the parts they leave from and land on.
      if (leaving && state.from !== 0) act(state.from, now, f, dt);
      if (arriving && state.next !== 0) act(state.next, now, f, dt);
      vapour.follow(leaving ? surfaceOf(state.from) : null, arriving ? surfaceOf(state.next) : null);
      const fromWord = slots[state.from].word, toWord = slots[state.next].word;
      state.chars = leaving ? Math.round(fromWord.length * (1 - u / LEAVE)) : arriving ? Math.round(toWord.length * MathUtils.clamp((u - ARRIVE) / ((1 - ARRIVE) * 0.8), 0, 1)) : 0;
      const ratio = o.renderer.getPixelRatio();
      vapour.update(u, now / 1000, 2.3 * ratio * 7.5 * (f.height / 900), f.width * ratio, f.height * ratio);
      moving = true;
      if (u >= 1) {
        DISSOLVE.amount.value = 0;
        state.visible = 1;
        state.doodle = state.next === 0 ? 1 : 0;
        state.idx = state.next;
        state.phase = "hold";
        state.t0 = now;
        state.next = (state.idx + 1) % slots.length;
        only(state.idx);
        if (state.idx !== 0) slots[state.idx].act?.fade(1);
        if (state.pending && state.idx !== 0 && !f.leave) state.open = 1;
        state.pending = false;
        ensure(state.next);
      }
    }

    // The robot on show does its job.
    if (state.phase === "hold" && state.idx !== 0) {
      act(state.idx, now, f, dt);
      moving = true;
    }

    // Doodle holding still needs no frames: sleep until its turn ends.
    if (!moving && state.phase === "hold" && !f.leave && !f.busy) {
      const wait = slots[state.idx].hold * 1000 - (now - state.t0);
      if (wait > 0) state.timer = window.setTimeout(o.invalidate, wait + 5);
    }
    return moving;
  }

  return {
    get index() { return state.idx; },
    get word() { return slots[state.phase === "change" && (performance.now() - state.t0) / 1000 / (state.fast ? CHANGE_FAST : CHANGE) >= ARRIVE ? state.next : state.phase === "change" ? state.from : state.idx].word; },
    get chars() { return state.chars; },
    /** How solid the robot on show is, for the shadows: 0 in the cloud, 1 whole. */
    get visible() { return state.visible; },
    /** How solid Doodle is: 1 on show, 0 gone to vapour or away. */
    get doodle() { return state.doodle; },
    /** Whether Doodle is at work in the opening frame: while it is seen, forming and going to vapour
     *  included. */
    get doodleActs(): boolean {
      if (!cycling) return false;
      if (state.phase === "hold") return state.idx === 0;
      const u = (performance.now() - state.t0) / 1000 / (state.fast ? CHANGE_FAST : CHANGE);
      return (state.from === 0 && u < LEAVE) || (state.next === 0 && u >= ARRIVE);
    },
    /** How open the robot on show is, when it is not Doodle. */
    get opened() { return state.opening; },
    get busy() { return state.open > 0 || state.opening > 0; },
    tick,
    /** Starts loading the first robot after Doodle, once the page has painted. */
    prepare(now: number) {
      state.t0 = now + 600; // Doodle holds a little longer on arrival
      if (cycling) window.setTimeout(() => ensure(1), 0);
    },
    /** Meshes of the robot on show, for picking. */
    shown(): Mesh[] {
      const u = state.phase === "change" ? (performance.now() - state.t0) / 1000 / (state.fast ? CHANGE_FAST : CHANGE) : 0;
      const i = u >= ARRIVE ? state.next : state.idx;
      return i === 0 ? o.doodle.meshes : slots[i].robot?.meshes ?? [];
    },
    /** A click on a robot other than Doodle opens or closes it; false when Doodle should handle it. */
    click(): boolean {
      if (state.phase !== "hold") {
        // As the next robot forms, the click is for it; before that there is nothing to open.
        const u = (performance.now() - state.t0) / 1000 / (state.fast ? CHANGE_FAST : CHANGE);
        if (state.next !== 0 && u >= ARRIVE) state.pending = !state.pending;
        return true;
      }
      if (state.idx === 0) return false;
      state.open = state.open > 0 ? 0 : 1;
      if (state.open === 0) state.t0 = performance.now(); // a moment to look before the next
      o.invalidate();
      return true;
    },
    /** Compiles the vapour's shader up front, so the first change starts without a hitch. */
    compile() {
      vapour.points.visible = true;
      o.renderer.compile(o.scene, o.camera);
      vapour.points.visible = false;
    },
    /** Doodle alone, whole, for stills. Returns a function that restores the frame. */
    doodleOnly() {
      const saved = { idx: state.idx, amount: DISSOLVE.amount.value, vapour: vapour.points.visible };
      only(0);
      DISSOLVE.amount.value = 0;
      vapour.points.visible = false;
      return () => {
        only(saved.idx);
        DISSOLVE.amount.value = saved.amount;
        vapour.points.visible = saved.vapour;
      };
    },
    dispose() {
      window.clearTimeout(state.timer);
      vapour.dispose();
    },
  };
}

export type Opening = ReturnType<typeof createOpening>;
