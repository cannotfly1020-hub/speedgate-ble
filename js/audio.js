const MUTE_STORE = "speedgate-ble-audio-v1";

let ctx = null;
let muted = loadMuted();

function loadMuted() {
  try {
    return localStorage.getItem(MUTE_STORE) === "1";
  } catch {
    return false;
  }
}

function saveMuted() {
  try {
    localStorage.setItem(MUTE_STORE, muted ? "1" : "0");
  } catch {
    /* 保存できなくても再生可否だけ切り替える */
  }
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

export async function unlockAudio() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) ctx = new Ctor();
  if (ctx.state === "suspended") {
    try { await ctx.resume(); } catch { /* ユーザ操作前は resume できない */ }
  }
  return ctx;
}

function tone(freq, durationMs, startOffsetSec, volume) {
  if (!ctx || muted) return;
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

export async function playStartCue() {
  await unlockAudio();
  if (!ctx || muted) return false;
  tone(880, 120, 0, 0.18);
  tone(1320, 420, 0.22, 0.2);
  return true;
}

export async function playGoalCue() {
  await unlockAudio();
  if (!ctx || muted) return false;
  tone(1760, 90, 0, 0.16);
  return true;
}
