const MUTE_STORE = "speedgate-ble-audio-v1";

let ctx = null;
let muted = loadMuted();
let lastUnlockReason = "";

function storage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function loadMuted() {
  try {
    const store = storage();
    return Boolean(store && store.getItem(MUTE_STORE) === "1");
  } catch {
    return false;
  }
}

function saveMuted() {
  try {
    const store = storage();
    if (store) store.setItem(MUTE_STORE, muted ? "1" : "0");
  } catch {
    /* 保存できなくても再生可否だけ切り替える */
  }
}

function audioCtor() {
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

export function isMuted() {
  return muted;
}

export function setMuted(next) {
  muted = Boolean(next);
  saveMuted();
  return muted;
}

export function toggleMuted() {
  return setMuted(!muted);
}

export function reloadMutedFromStore() {
  muted = loadMuted();
  return muted;
}

export async function unlockAudio() {
  const Ctor = audioCtor();
  if (!Ctor) {
    lastUnlockReason = "unsupported";
    return null;
  }
  if (!ctx) ctx = new Ctor();
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      lastUnlockReason = "resume-failed";
      return ctx;
    }
  }
  lastUnlockReason = ctx.state === "running" ? "" : "not-running";
  return ctx;
}

function tone(freq, durationMs, startOffsetSec, volume) {
  if (!ctx || muted || ctx.state !== "running") {
    throw new Error("audio-not-running");
  }
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const start = ctx.currentTime + startOffsetSec;
  const end = start + durationMs / 1000;
  osc.type = "square";
  osc.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(end + 0.02);
}

async function playTones(schedule) {
  if (muted) return { ok: false, reason: "muted" };
  await unlockAudio();
  if (!ctx) return { ok: false, reason: lastUnlockReason || "unsupported" };
  if (ctx.state !== "running") return { ok: false, reason: lastUnlockReason || "not-running" };
  try {
    schedule();
    return { ok: true, reason: "" };
  } catch {
    return { ok: false, reason: "play-failed" };
  }
}

export async function playStartCue() {
  return playTones(() => {
    tone(880, 120, 0, 0.18);
    tone(1320, 420, 0.22, 0.2);
  });
}

export async function playGoalCue() {
  return playTones(() => {
    tone(1760, 90, 0, 0.16);
  });
}
