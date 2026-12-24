// The capsule's five white bars. They rise with the voice, fall to dots that hop
// while the text is prepared, and close into a check once it is pasted.

// In CSS pixels. Multiples of 4 stay whole at every scale Windows offers.
const WIDTH = 36;
const HEIGHT = 20;
const BAR = 3;
const PITCH = 7;
const RISE = 13;
// The middle bar is the tallest one and the first to hear the voice.
const WEIGHTS = [0.5, 0.82, 1, 0.76, 0.46];
const MIDDLE = 2;
const STAGGER_MS = 40;
// Up fast and down slower, so a syllable shows and nothing trembles.
const ATTACK_MS = 35;
const RELEASE_MS = 130;
const SETTLE_MS = 160;
const CLOSE_MS = 130;
const CHECK_FROM_MS = 90;
const CHECK_MS = 210;
const CHECK = [[-4.4, 0.2], [-1.3, 3.3], [4.6, -3.1]];

const clamp = (value) => Math.max(0, Math.min(1, value));
const mix = (from, to, amount) => from + (to - from) * amount;
const easeOut = (amount) => 1 - (1 - clamp(amount)) ** 3;

export function followVoice(level, target, elapsedMs) {
  const pace = target > level ? ATTACK_MS : RELEASE_MS;
  return target + (level - target) * Math.exp(-elapsedMs / pace);
}

export function spokenHeight(bar, level, now) {
  const sway = 0.8 + 0.3 * Math.sin(now / (74 + bar * 13) + bar * 2.1);
  return BAR + RISE * clamp(level * WEIGHTS[bar] * sway);
}

// Transcribing hops to the right. Revising, the second wait, comes back slower.
export function waitingHeight(bar, ageMs, state) {
  const [turn, order] = state === "revising" ? [150, WEIGHTS.length - 1 - bar] : [105, bar];
  return BAR + 5 * Math.max(0, Math.sin(ageMs / turn - order * 0.8)) ** 2;
}

export function createCapsuleBars(canvas) {
  const context = canvas.getContext("2d");
  let state = "idle";
  let since = 0;
  let target = 0;
  let level = 0;
  // The voice of the last moments: the outer bars hear it a little later.
  let heard = [];
  let heights = WEIGHTS.map(() => BAR);
  let settledFrom = heights;
  let frame = null;
  let lastFrame = 0;

  // Also follows the pill to a monitor with another scale.
  function fit() {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(WIDTH * ratio);
    const height = Math.round(HEIGHT * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    } else {
      context.clearRect(0, 0, width, height);
    }
    return ratio;
  }

  // Whole device pixels, so the bars have crisp sides.
  function drawBars(ratio, closing) {
    const thick = Math.round(BAR * ratio);
    const pitch = Math.round(PITCH * ratio);
    const center = Math.round((canvas.width - thick) / 2);
    const middle = Math.floor(canvas.height / 2) + (thick % 2) / 2;
    context.globalAlpha = 1 - closing;
    context.fillStyle = "#fff";
    for (const [bar, height] of heights.entries()) {
      const tall = Math.max(thick, height * ratio);
      context.beginPath();
      context.roundRect(center + (bar - MIDDLE) * pitch * (1 - closing), middle - tall / 2, thick, tall, thick / 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }

  function drawCheck(ratio, amount) {
    const [start, corner, end] = CHECK.map(([x, y]) => [canvas.width / 2 + x * ratio, canvas.height / 2 + y * ratio]);
    const down = clamp(amount / 0.4);
    const up = clamp((amount - 0.4) / 0.6);
    context.strokeStyle = "#fff";
    context.lineWidth = 2 * ratio;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(...start);
    context.lineTo(mix(start[0], corner[0], down), mix(start[1], corner[1], down));
    if (up > 0) context.lineTo(mix(corner[0], end[0], up), mix(corner[1], end[1], up));
    context.stroke();
  }

  function listen(now) {
    level = followVoice(level, target, Math.max(0, now - lastFrame));
    heard = [...heard.filter(({ at }) => now - at <= STAGGER_MS * MIDDLE + 40), { at: now, level }];
  }
  const levelAt = (moment) => heard.findLast(({ at }) => at <= moment)?.level ?? 0;

  function heightAt(bar, now, age) {
    if (state === "recording") {
      return spokenHeight(bar, levelAt(now - Math.abs(bar - MIDDLE) * STAGGER_MS), now);
    }
    return state === "success" ? BAR : waitingHeight(bar, age, state);
  }

  function draw(now) {
    const age = Math.max(0, now - since);
    if (state === "recording") listen(now);
    lastFrame = now;
    heights = settledFrom.map((from, bar) => mix(from, heightAt(bar, now, age), easeOut(age / SETTLE_MS)));

    const ratio = fit();
    const closing = state === "success" ? easeOut(age / CLOSE_MS) : 0;
    if (closing < 1) drawBars(ratio, closing);
    const checked = state === "success" ? (age - CHECK_FROM_MS) / CHECK_MS : 0;
    if (checked > 0) drawCheck(ratio, checked);
    frame = checked >= 1 ? null : window.requestAnimationFrame(draw);
  }

  // The last picture stays, for the pill to fade out with it.
  function stop() {
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
    level = 0;
    heard = [];
    heights = WEIGHTS.map(() => BAR);
  }

  return {
    // Called on every capsule state. Only these four move, so the hidden
    // capsule costs nothing.
    update({ state: next, level: nextLevel = 0 }) {
      target = clamp(Number(nextLevel) || 0);
      if (next === state) return;
      state = next;
      if (!["recording", "processing", "revising", "success"].includes(state)) {
        stop();
        return;
      }
      since = lastFrame = window.performance.now();
      settledFrom = heights;
      if (frame === null) frame = window.requestAnimationFrame(draw);
    },
  };
}
