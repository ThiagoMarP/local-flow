// Brings the backdrop and the living logo to life: turns the state of the
// dictation into smooth motion, decides how often to draw, and stops drawing
// when nobody is looking. flow-field.js and atom.js do the drawing.
import { RESTING_ANGLE, paintAtom, paintSmallAtom } from "./atom.js";
import { CELL, createView, moodFor, paintField } from "./flow-field.js";
import { createSurface } from "./pixels.js";

const WORKING = new Set(["requesting", "recording", "processing", "revising", "discarding"]);
// Radians per second of the electrons.
const ORBIT_SPEED = { off: 0, idle: 0.8, recording: 1.7, processing: 3.2, revising: 2.4, success: 1.4, error: 0.3 };
const ATOM_CELL = 2.5;
// On a big monitor the cells grow instead of multiplying: it is the same
// picture and a frame costs the same as on a laptop.
const MAX_CELLS = 60_000;
const RING_SECONDS = 0.9;
const RED_SECONDS = 1.6;
const SCENE_SECONDS = 0.45;
// The longest step the motion takes at once, so that coming back from a pause
// does not make everything jump.
const MAX_STEP = 0.1;

const clamp = (value) => Math.max(0, Math.min(1, value));
const smooth = (value) => value * value * (3 - 2 * value);
// Exponential easing that does not depend on the frame rate.
const ease = (from, to, seconds, tau) => to + (from - to) * Math.exp(-seconds / tau);

// The states of the dictation, in the words the field knows.
function moodName(state) {
  if (state === "requesting") return "recording";
  if (state === "booting") return "off";
  if (state === "discarding" || state === "setup-required") return "idle";
  return state;
}

// Frames per second for a situation. 0 leaves the last picture on screen.
export function frameRate({ state, visible, focused, reducedMotion, settling }) {
  if (!visible || reducedMotion) return 0;
  if (WORKING.has(state) || settling) return focused ? 24 : 12;
  return focused ? 15 : 0;
}

// Everything that moves, advanced by elapsed time only. No canvas in here.
export function createMotion() {
  let name = "off";
  let mood = moodFor(name);
  let voice = 0;
  let sceneAt = 1;
  let sceneTo = 1;
  let redLeft = 0;
  const values = {
    flow: 60,
    drift: 21,
    pull: 0,
    gain: mood.gain,
    veins: mood.veins,
    level: 0,
    ring: 0,
    red: false,
    scene: 1,
    angle: RESTING_ANGLE,
  };

  return {
    values,
    get mood() {
      return name;
    },
    // Still on the way to where the current state wants to be.
    get settling() {
      return Math.abs(values.gain - mood.gain) > 0.01 ||
        Math.abs(values.pull - mood.pull) > 0.5 ||
        values.level > 0.02 || values.ring > 0 || redLeft > 0 || sceneAt !== sceneTo;
    },
    setState(state) {
      const next = moodName(state);
      if (next === name) return;
      name = next;
      mood = moodFor(name);
      if (name !== "recording") voice = 0;
      if (name === "success") values.ring = 1;
      redLeft = name === "error" ? RED_SECONDS : 0;
      values.red = redLeft > 0;
    },
    setLevel(level) {
      voice = name === "recording" ? clamp(level) : 0;
    },
    setScene(open) {
      sceneTo = open ? 1 : 0;
    },
    step(elapsed) {
      const seconds = Math.min(MAX_STEP, Math.max(0, elapsed));
      values.gain = ease(values.gain, mood.gain, seconds, 0.25);
      values.veins = ease(values.veins, mood.veins, seconds, 0.25);
      values.pull = ease(values.pull, mood.pull, seconds, 2.5);
      values.level = ease(values.level, voice, seconds, voice > values.level ? 0.06 : 0.22);
      values.flow += mood.speed * seconds;
      values.drift += mood.drift * seconds;
      values.angle = (values.angle + (ORBIT_SPEED[name] || 0) * seconds) % (Math.PI * 2);
      values.ring = Math.max(0, values.ring - seconds / RING_SECONDS);
      redLeft = Math.max(0, redLeft - seconds);
      values.red = redLeft > 0;
      const stride = seconds / SCENE_SECONDS;
      sceneAt = sceneTo > sceneAt ? Math.min(sceneTo, sceneAt + stride) : Math.max(sceneTo, sceneAt - stride);
      values.scene = smooth(sceneAt);
    },
    // With reduced motion each state is a still picture, not a transition.
    settle() {
      values.gain = mood.gain;
      values.veins = mood.veins;
      values.pull = 0;
      values.level = 0;
      values.ring = 0;
      values.angle = RESTING_ANGLE;
      redLeft = 0;
      values.red = name === "error";
      sceneAt = sceneTo;
      values.scene = sceneTo;
    },
  };
}

// How the logo looks in each mood. At rest it is the logo with one slow
// electron; at work both orbits carry light and the nucleus follows the voice.
export function atomLook(mood, { angle, level }) {
  if (mood === "off") return { angle, light: 0.3, trail: 0 };
  if (mood === "error") return { angle, light: 0.5, trail: 1.6, red: true };
  if (mood === "idle" || mood === "success") return { angle, light: 0.5, trail: 2.2 };
  return { angle, light: 0.34 + level * 0.3, trail: 2.8, electrons: 2, pulse: level };
}

// A cell has to be a whole number of device pixels, or the scaled canvas would
// show cells of different widths.
const cellSize = (size, ratio) => Math.max(1, Math.round(size * ratio)) / ratio;

// `backdrop` covers the window, `atom` is the living logo on Início and `mark`
// the small one in the title bar. The layout is in CSS pixels of the window:
// { focus: { x, y, rx, ry }, fade: { edge, reach, amount } or null (where the
// cards begin and how far around it the light fades), aside: width of the
// sidebar (0 without it), buttons: { left, bottom } of the window's own, in the
// top right corner, or null, atom: size }.
export function createFieldController({ backdrop, atom, mark, view = window }) {
  const motion = createMotion();
  const field = createSurface(backdrop);
  const logo = createSurface(atom);
  const title = createSurface(mark);
  const reduced = view.matchMedia("(prefers-reduced-motion: reduce)");
  const presence = { visible: true, focused: view.document.hasFocus() };
  let state = "booting";
  let layout = {
    focus: { x: view.innerWidth / 2, y: view.innerHeight / 3, rx: 190, ry: 170 },
    fade: null,
    atom: 140,
  };
  let grid = null;
  let atomCells = 0;
  let titleRatio = 0;
  let stale = true;
  let timer = 0;
  let frame = 0;
  let drawnAt = 0;

  function measure() {
    stale = false;
    const ratio = view.devicePixelRatio || 1;
    const { innerWidth: width, innerHeight: height } = view;
    const cell = cellSize(Math.max(CELL, Math.sqrt(width * height / MAX_CELLS)), ratio);
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const { focus, fade, aside = 0, buttons } = layout;
    grid = createView({
      cols,
      rows,
      focus: {
        x: Math.round(focus.x / cell),
        y: Math.round(focus.y / cell),
        rx: focus.rx / cell,
        ry: focus.ry / cell,
      },
      fade: fade && { edge: Math.floor(fade.edge / cell), reach: fade.reach / cell, amount: fade.amount },
      aside: Math.round(aside / cell),
      buttons: buttons && { left: Math.floor(buttons.left / cell), bottom: Math.ceil(buttons.bottom / cell) },
    });
    field.resize(cols, rows, cell);

    const atomCell = cellSize(ATOM_CELL, ratio);
    // An even number of cells keeps the nucleus centred.
    atomCells = Math.round(layout.atom / atomCell / 2) * 2;
    logo.resize(atomCells, atomCells, atomCell);

    if (titleRatio === ratio) return;
    titleRatio = ratio;
    const size = Math.round(20 * ratio);
    title.resize(size, size, 1 / ratio);
    paintSmallAtom(title.pixels, size);
    title.show();
  }

  function draw(now) {
    frame = 0;
    if (stale) measure();
    if (reduced.matches) motion.settle();
    else if (drawnAt) motion.step((now - drawnAt) / 1000);
    drawnAt = now;
    const { values } = motion;
    paintField(field.pixels, grid, values.scene, values);
    field.show();
    if (values.scene > 0) {
      paintAtom(logo.pixels, atomCells, atomLook(motion.mood, values));
      logo.show();
    }
    schedule();
  }

  // One frame at a time, with a timer in between: asking for every frame of the
  // display would wake the GPU 60 to 240 times a second.
  function schedule() {
    const fps = frameRate({
      state, ...presence, reducedMotion: reduced.matches, settling: motion.settling,
    });
    if (!fps) {
      drawnAt = 0;
      return;
    }
    const wait = Math.max(0, 1000 / fps - (view.performance.now() - drawnAt) - 4);
    timer = view.setTimeout(() => {
      frame = view.requestAnimationFrame(draw);
    }, wait);
  }

  // Draws as soon as possible, whatever the rate says. A hidden window waits
  // until it is shown again.
  function refresh() {
    if (!presence.visible || frame) return;
    view.clearTimeout(timer);
    frame = view.requestAnimationFrame(draw);
  }

  function relayout() {
    stale = true;
    refresh();
  }

  view.addEventListener("resize", relayout);
  reduced.addEventListener("change", refresh);
  refresh();

  return {
    setState(next) {
      if (next === state) return;
      state = next;
      motion.setState(next);
      refresh();
    },
    setLevel: motion.setLevel,
    // Início shows the whole field; the other pages, only a corner of light.
    setScene(open) {
      motion.setScene(open);
      refresh();
    },
    setLayout(next) {
      layout = next;
      relayout();
    },
    setPresence(next) {
      Object.assign(presence, next);
      refresh();
    },
  };
}
