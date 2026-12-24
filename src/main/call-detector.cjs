// Turns "which programs have the microphone open" (call-monitor.ps1) into "a
// call started" and "the call ended".

// A device test or a page asking for permission opens the microphone for a
// moment; a call keeps it.
const START_MS = 3000;
// Changing the headset or the voice channel closes it for a moment.
const END_MS = 10000;

// needsSound: these also record voice messages, which open the microphone with
// nothing playing. In a call the other side is heard.
const PROGRAMS = new Map([
  ["discord", { label: "Discord" }],
  ["discordptb", { label: "Discord" }],
  ["discordcanary", { label: "Discord" }],
  ["zoom", { label: "Zoom" }],
  ["ms-teams", { label: "Teams" }],
  ["teams", { label: "Teams" }],
  ["slack", { label: "Slack" }],
  ["webex", { label: "Webex" }],
  ["ciscocollabhost", { label: "Webex" }],
  ["skype", { label: "Skype" }],
  ["element", { label: "Element" }],
  ["signal", { label: "Signal", needsSound: true }],
  ["whatsapp", { label: "WhatsApp", needsSound: true }],
  ["whatsapp.root", { label: "WhatsApp", needsSound: true }],
  ["telegram", { label: "Telegram", needsSound: true }],
]);

// In a browser only the title of the open tab tells one page from another.
const PAGES = [
  { pattern: /google meet|(^|\s)meet\s*[-–—:|]\s/i, label: "Google Meet" },
  { pattern: /\bzoom\b/i, label: "Zoom" },
  { pattern: /microsoft teams/i, label: "Teams" },
  { pattern: /\bdiscord\b/i, label: "Discord" },
  { pattern: /\bwhereby\b/i, label: "Whereby" },
  { pattern: /\bwebex\b/i, label: "Webex" },
  { pattern: /\bjitsi\b/i, label: "Jitsi" },
  { pattern: /\bslack\b/i, label: "Slack" },
  { pattern: /\bwhatsapp\b/i, label: "WhatsApp", needsSound: true },
  { pattern: /\btelegram\b/i, label: "Telegram", needsSound: true },
];

// { key, label } of the call `app` is in, or null.
function identifyCall(app) {
  if (!app?.capture) return null;
  const found = PROGRAMS.get(app.name) ||
    PAGES.find(({ pattern }) => (app.titles || []).some((title) => pattern.test(title)));
  if (!found || (found.needsSound && !app.render)) return null;
  return { key: app.name, label: found.label };
}

class CallDetector {
  constructor({ onStart, onEnd, startMs = START_MS, endMs = END_MS }) {
    this.onStart = onStart;
    this.onEnd = onEnd;
    this.startMs = startMs;
    this.endMs = endMs;
    // By program: { call, started, timer }
    this.calls = new Map();
  }

  update(apps) {
    const byName = new Map((Array.isArray(apps) ? apps : []).map((app) => [app.name, app]));
    for (const [key, entry] of this.calls) {
      if (!entry.started) {
        if (!identifyCall(byName.get(key))) this.forget(key);
        continue;
      }
      // Once it is a call it stays one for as long as the microphone is open:
      // in the browser, the tab on screen may be another one by now. A program
      // that closes the microphone while muted still plays the other side.
      const app = byName.get(key);
      const alive = app?.capture || (app?.render && PROGRAMS.has(key));
      if (alive) {
        clearTimeout(entry.timer);
        entry.timer = null;
      } else if (!entry.timer) {
        entry.timer = setTimeout(() => {
          this.calls.delete(key);
          this.onEnd(entry.call);
        }, this.endMs);
      }
    }
    for (const app of byName.values()) {
      const call = identifyCall(app);
      if (!call || this.calls.has(call.key)) continue;
      const entry = { call, started: false, timer: null };
      entry.timer = setTimeout(() => {
        entry.started = true;
        entry.timer = null;
        this.onStart(call);
      }, this.startMs);
      this.calls.set(call.key, entry);
    }
  }

  forget(key) {
    clearTimeout(this.calls.get(key)?.timer);
    this.calls.delete(key);
  }

  // The calls in progress, oldest first.
  current() {
    return [...this.calls.values()].filter((entry) => entry.started).map((entry) => entry.call);
  }

  reset() {
    for (const key of [...this.calls.keys()]) this.forget(key);
  }
}

module.exports = { CallDetector, identifyCall };
