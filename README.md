# Mango website

The one-page site for [Mango](https://github.com/keivalya/mango), at https://mango.keivalya.com/.
Vite, TypeScript and Three.js.

```sh
npm ci
npm run dev        # http://localhost:5173/
npm run build      # type-check, then write dist/
npm run preview    # serve dist/ at http://localhost:4173/
```

## The opening frame

Mango is not one robot, so the first frame is not one robot. Under the headline, the end of a
request is typed ("a robot that walks.") while the robot built from it rises from the floor like a
print, holds, and sinks away for the next: Doodle first, then fifteen other Mango builds, each from
its own one-line request. Every robot is scaled to take Doodle's place in the frame, no taller on
screen than Doodle, so the words above stay clear. Each one is fetched just before its turn.
Scrolling brings Doodle back, and the story follows it. A click on any other robot holds it there
for a few seconds. Reduced motion and `?hold` keep Doodle in place.

## The story

One scroll tells how Mango turns a sentence into Doodle, the drawing robot in Mango's
`examples/doodle/`. Everything on screen comes from that project:

1. the finished robot;
2. the request it was made from;
3. its construction lines, then the CAD edges, then the solid parts;
4. the assembly opened along its own axes;
5. the replayed square, requested against simulated, with the marker's measured error;
6. the files Mango writes, with the printable deck on a 100 mm bed.

The motion is Mango's ideal kinematic replay, the same model Studio uses: corner 3 lands at
(−49.92, 49.92) mm, 0.08 mm from the requested path. It is a simulation, not a measurement of a
physical robot. The page never claims otherwise.

The story is a pure function of scroll position (`src/story.ts`). It plays the same in both
directions, and there is no scroll-jacking.

## What lives where

- `index.html` holds the whole page. The headline, the GitHub link and the first frame work
  without JavaScript. A screen-reader list describes every moment with its real figures.
- `src/main.ts` decides between the live scene and the still sequence. Stills are used for reduced
  motion, Save-Data, low-power devices, no WebGL, `?static`, and a model that fails to load. It
  also places the overlays and the leader-line labels.
- `src/story.ts` maps scroll progress to camera keys, construction, explode, motion time and
  overlay opacity.
- `src/scene/`:
  - `doodle.ts` assembles the CAD parts, their explode offsets and the parts layout;
  - `kinematics.ts` replays the differential drive exactly;
  - `materials.ts` holds the printed, aluminium, rubber and felt surfaces;
  - `shadow.ts` is the contact shadow;
  - `studio.ts` is the environment lighting;
  - `fleet.ts` loads the other robots of the opening frame, measures each as the opening camera
    sees it, and scales it to Doodle's place;
  - `stage.ts` holds the camera, input, labels, the opening frame's sequence and the
    render-on-demand loop.
- `src/fleet.json` lists those robots in order, with the end of each one's request.
- `public/`:
  - `doodle.glb`, the Meshopt-compressed model;
  - `fleet/`, one Meshopt-compressed model per robot of the opening frame, 30 to 70 KB each;
  - `stills/`, the poster and fallback frames, with `stills.json` for their label positions;
  - the Geist subset (OFL, licence alongside), the favicon and `og.jpg`.

## Regenerating assets

- **Model.** `npm run model` re-exports Doodle from its build123d source into `public/doodle.glb`.
  The export includes the true CAD feature edges for the wireframe. It reads Doodle from a Mango
  checkout and uses that checkout's `.venv` with build123d: `../mango` by default, or set
  `MANGO=/path/to/mango`. The site build does not need it.
- **Robots of the opening frame.** `npm run fleet` packs them into `public/fleet/` and
  `src/fleet.json`. It reads a folder of Mango builds, one per robot (`robot.json` with its parts,
  materials and colours, and an STL per part): `../mango-countless/render/robots` by default, or
  set `FLEET=/path/to/robots`. The order and the request endings are at the top of
  `scripts/pack_fleet.mjs`.
- **Stills and social image.** The posters, the fallback stills and `og.jpg` are rendered from the
  live scene with the poster camera, so the first frame and the live scene match. After changing
  the scene, run `npm run dev` and then `npm run capture`. It uses the installed Chrome through
  playwright-core.

## Checks

`npm run verify -- http://localhost:4173/` runs against `npm run preview`. It checks:

- the first frame, the single link, every story moment and scrolling back, at 320, 390, 768, 1024,
  1440 and 1920px;
- the opening frame: Doodle first, then each robot in order as its request is typed, no long tasks
  while robots load, a still scene while one holds, a click that holds a robot, Doodle's return on
  scrolling, and robots that fail to load being skipped;
- click, drag, keyboard and touch inspection, each returning to the composed view (with `?hold`,
  so Doodle stays in the opening frame);
- that the scene renders on demand: no frames at rest;
- the reduced-motion, no-WebGL, failed-model and no-JavaScript fallbacks;
- throttled mobile and slow-network loads;
- LCP, CLS, INP, frame rate and transfer size, counting every robot of the opening frame.

Pass a folder as a second argument to save screenshots. Headless Chrome paces animation frames
unevenly, and a busy machine inflates INP. Set `HEADED=1` to measure on a real display.

## Deploying

`.github/workflows/pages.yml` builds and deploys on every push to `main`, or by hand. The
repository's Pages source must be "GitHub Actions".

The site is served from the root of the custom domain `mango.keivalya.com`, which is set in the
repository's Pages settings, with a DNS `CNAME` record from `mango` to `keivalya.github.io`. Keep
`base: "/"` in `vite.config.ts`: any other base breaks every asset path on the live site.
