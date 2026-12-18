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
request is typed ("a robot that walks.") while the robot built from it does that job on the spot:
Doodle first, then fifteen other Mango builds, each from its own one-line request. Each stays for
3 to 3.5 seconds, as long as its job takes to read (`STAY` in `acts.ts`). Then it goes up in a slow,
light whirlwind, fine streaks in the robot's own colours, that spirals down into the next robot as the
words are erased and the next request typed. The points leave each surface exactly where the
dissolve reaches it, from the same noise, and the dissolving edge glows in that surface's colour.
Both robots keep working through the change, and the points follow the parts they leave and land
on, so one job flows into the next without a pause.

Each robot works in its own place. Joints follow the robot's own kinematic replay from Mango where
that replay shows the job (the quadruped's gait, the arm's pick and place, the sorter's chute and
gate, the mallets' strikes); robots whose replay drives across the floor keep their wheels turning
while the world moves instead (the rover over terrain sliding beneath it, air streaming past the
racer, Doodle's line trailing away behind it). The desk lamp is a small character, in the
manner of expressive robot lamps: it wakes as it forms and its light flickers on, looks about,
notices you with a nod, leans in to peer and bounces away. With a mouse it watches the cursor in
glances, head first, leans in when the cursor comes close, flinches from a sudden flick and nods
when the cursor rests. The sun tracker turns its panel to the cursor.
Props such as ink, bricks, kibble, water and steam are drawn in each robot's own frame.

Every robot is scaled to take Doodle's place in the frame, no taller on screen than Doodle, so the
words above stay clear, and each is fetched just before its turn. A click opens the robot on show
into its parts and holds it there; another click closes it. Scrolling brings Doodle back, and the
story follows it. Reduced motion and `?hold` keep Doodle in place and still.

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

- `index.html` holds the whole page. The headline, the header links (Download, which points at the
  install guide until there is a desktop app, and the repository with its star count) and the first
  frame work without JavaScript. The star count is written in at build time by a plugin in
  `vite.config.ts`; without the network the link reads "GitHub". Once the page has loaded,
  `src/main.ts` asks GitHub for the current count and updates the link, so new stars show without a
  rebuild (`src/stars.ts` formats it for both). A screen-reader list describes every moment with its real figures.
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
    sees it, scales it to Doodle's place and rigs it: one bone per part, posed from its joint
    chain, with an exploded position for each part;
  - `acts.ts` is what each of those robots does while it is on show;
  - `vapour.ts` is the whirlwind between two robots, and `strokes.ts` the cartoon lines (air, sound,
    steam, ink) drawn at a constant width on screen;
  - `opening.ts` runs the opening frame: the order, the changes, the typed request and the
    exploded view;
  - `stage.ts` holds the camera, input, labels, Doodle's drawing in the opening frame and the
    render-on-demand loop.
- `src/fleet.json` lists those robots in order, with the end of each one's request.
- `public/`:
  - `doodle.glb`, the Meshopt-compressed model;
  - `fleet/`, one Meshopt-compressed model per robot of the opening frame, 35 to 85 KB each:
    surfaces merged by material with each vertex tagged with its part, plus the part list, the
    joint chains and the replay at 30 Hz;
  - `stills/`, the poster and fallback frames, with `stills.json` for their label positions;
  - the Geist subset (OFL, licence alongside), the favicon and `og.jpg`.
- `robots/` is the source of `public/fleet/`: one Mango build per robot of the opening frame
  (`robot.json` and the STL of each part it lists). Only `npm run fleet` reads it; the site build
  does not.
- `mango-launch-videos/` (ignored by git) holds the final renders of the launch film: the preview
  cut, 1080p and 4K.

## Regenerating assets

- **Model.** `npm run model` re-exports Doodle from its build123d source into `public/doodle.glb`.
  The export includes the true CAD feature edges for the wireframe. It reads Doodle from a Mango
  checkout and uses that checkout's `.venv` with build123d: `../mango` by default, or set
  `MANGO=/path/to/mango`. The site build does not need it.
- **Robots of the opening frame.** `npm run fleet` packs them into `public/fleet/` and
  `src/fleet.json`. It reads a folder of Mango builds, one per robot (`robot.json` with its parts,
  materials, colours, joint chains and replay, and an STL per part): `robots/` by default, or
  set `FLEET=/path/to/robots`. The order and the request endings are at the top of
  `scripts/pack_fleet.mjs`.
- **Stills and social image.** The posters, the fallback stills and `og.jpg` are rendered from the
  live scene with the poster camera, so the first frame and the live scene match. After changing
  the scene, run `npm run dev` and then `npm run capture`. It uses the installed Chrome through
  playwright-core.

## Checks

`npm run verify -- http://localhost:4173/` runs against `npm run preview`. It checks:

- the first frame, the two header links, every story moment and scrolling back, at 320, 390, 768, 1024,
  1440 and 1920px;
- the opening frame: Doodle first, then each robot in order as its request is typed, no long tasks
  while robots load, work and change, a robot that keeps working while on show, a click that opens
  a robot and holds it, Doodle's return on scrolling, a still scene once the story begins, and
  robots that fail to load being skipped;
- click, drag, keyboard and touch inspection, each returning to the composed view (with `?hold`,
  so Doodle stays in the opening frame);
- that the scene renders on demand: no frames at rest;
- the reduced-motion, no-WebGL, failed-model and no-JavaScript fallbacks;
- throttled mobile and slow-network loads;
- LCP, CLS, INP, frame rate and transfer size, counting every robot of the opening frame.

Pass a folder as a second argument to save screenshots. Headless Chrome paces animation frames
unevenly, and a busy machine inflates INP. Set `HEADED=1` to measure on a real display.

## Deploying

`.github/workflows/pages.yml` builds and deploys on every push to `main`, once a day (so the star
count written into the page, which visitors without JavaScript see, stays close), or by hand. The repository's Pages source must be "GitHub Actions".

The site is served from the root of the custom domain `mango.keivalya.com`, which is set in the
repository's Pages settings, with a DNS `CNAME` record from `mango` to `keivalya.github.io`. Keep
`base: "/"` in `vite.config.ts`: any other base breaks every asset path on the live site.
