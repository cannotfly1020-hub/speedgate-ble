import {
  GUEST_ID,
  GUEST_NAME,
  loadAthletes,
  saveAthletes,
} from "./storage.js";

export const QUEUE_STORE = "speedgate-ble-queue-v1";
export const DUP_GUARD_MS = 400;

function guestAthlete() {
  return { id: GUEST_ID, name: GUEST_NAME, number: "", bib: "", runs: [] };
}

function normalizeAthlete(row) {
  const bib = String(row.bib || row.number || "").trim();
  return {
    id: row.id,
    name: row.name,
    bib,
    number: bib,
    runs: Array.isArray(row.runs) ? row.runs.filter((run) => run && typeof run === "object") : [],
  };
}

function loadQueueState() {
  try {
    const raw = JSON.parse(localStorage.getItem(QUEUE_STORE) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveQueueState(state) {
  localStorage.setItem(QUEUE_STORE, JSON.stringify({
    cursor: state.cursor,
    undoStack: state.undoStack,
    lastSeq: state.lastSeq,
    lastEventAt: state.lastEventAt,
  }));
}

export function loadQueueAthletes() {
  const rows = loadAthletes().map(normalizeAthlete);
  return rows.length ? rows : [guestAthlete()];
}

export function persistQueueAthletes(athletes) {
  const registered = athletes.filter((row) => row.id !== GUEST_ID).map((row) => ({
    id: row.id,
    name: row.name,
    bib: row.bib || row.number || "",
    number: row.number || row.bib || "",
    runs: row.runs || [],
  }));
  saveAthletes(registered);
}

export function createQueue() {
  const athletes = loadQueueAthletes();
  const saved = loadQueueState();
  const cursor = Number.isInteger(saved.cursor) ? saved.cursor : 0;
  return {
    athletes,
    cursor: Math.max(0, Math.min(cursor, athletes.length)),
    undoStack: Array.isArray(saved.undoStack) ? saved.undoStack : [],
    lastSeq: saved.lastSeq == null ? null : saved.lastSeq,
    lastEventAt: Number(saved.lastEventAt) || 0,
  };
}

export function saveQueue(queue) {
  persistQueueAthletes(queue.athletes);
  saveQueueState(queue);
}

export function refreshQueueAthletes(queue) {
  const previous = new Map(queue.athletes.map((row) => [row.id, row]));
  const next = loadQueueAthletes().map((row) => {
    const old = previous.get(row.id);
    return old ? { ...row, runs: old.runs || row.runs || [] } : row;
  });
  queue.athletes = next;
  if (queue.cursor > next.length) queue.cursor = next.length;
  saveQueue(queue);
  return queue;
}

export function currentAthlete(queue) {
  if (queue.cursor >= queue.athletes.length) return null;
  return queue.athletes[queue.cursor] || null;
}

export function nextAthlete(queue) {
  if (queue.cursor + 1 >= queue.athletes.length) return null;
  return queue.athletes[queue.cursor + 1] || null;
}

export function athleteBestMs(athlete) {
  const times = (athlete && athlete.runs ? athlete.runs : [])
    .filter((run) => run.result !== "foul" && run.elapsedMs != null)
    .map((run) => Number(run.elapsedMs))
    .filter((value) => Number.isFinite(value));
  return times.length ? Math.min(...times) : null;
}

export function athleteLastRun(athlete) {
  if (!athlete || !athlete.runs || !athlete.runs.length) return null;
  return athlete.runs[athlete.runs.length - 1];
}

export function shouldIgnoreBeamEvent(queue, seq, { recordable = false, now = Date.now() } = {}) {
  if (seq != null && queue.lastSeq != null && Number(seq) === Number(queue.lastSeq)) {
    return { ignore: true, reason: "duplicate-seq" };
  }
  if (recordable && queue.lastEventAt && now - queue.lastEventAt < DUP_GUARD_MS) {
    return { ignore: true, reason: "duplicate-window" };
  }
  return { ignore: false };
}

export function rememberBeamEvent(queue, seq, { recordable = false, now = Date.now() } = {}) {
  queue.lastSeq = seq == null ? queue.lastSeq : seq;
  if (recordable) queue.lastEventAt = now;
  saveQueue(queue);
}

export function recordQueueRun(queue, run) {
  const athlete = currentAthlete(queue);
  if (!athlete) return { ok: false, reason: "complete" };
  const prevCursor = queue.cursor;
  const entry = {
    at: run.at || new Date().toLocaleString("ja-JP", { hour12: false }),
    result: run.result,
    elapsedMs: run.result === "foul" ? null : Math.round(run.elapsedMs),
    mode: run.mode,
    distanceM: run.distanceM ?? null,
    historyId: run.historyId || null,
    seq: run.seq ?? null,
  };
  athlete.runs.push(entry);
  queue.undoStack.push({
    athleteId: athlete.id,
    athleteName: athlete.name,
    prevCursor,
    run: entry,
  });
  if (run.result !== "foul") queue.cursor = Math.min(queue.cursor + 1, queue.athletes.length);
  saveQueue(queue);
  return { ok: true, athlete, entry, prevCursor, complete: queue.cursor >= queue.athletes.length };
}

export function moveCursor(queue, delta) {
  const next = queue.cursor + delta;
  if (next < 0 || next > queue.athletes.length) return { ok: false };
  queue.cursor = next;
  saveQueue(queue);
  return { ok: true, cursor: queue.cursor };
}

export function undoLastRun(queue) {
  const last = queue.undoStack.pop();
  if (!last) return { ok: false, reason: "empty" };
  const athlete = queue.athletes.find((row) => row.id === last.athleteId);
  if (athlete && athlete.runs.length) athlete.runs.pop();
  queue.cursor = last.prevCursor;
  saveQueue(queue);
  return { ok: true, undone: last };
}

export function resetQueue(queue, { clearRuns = false } = {}) {
  queue.cursor = 0;
  queue.undoStack = [];
  queue.lastSeq = null;
  queue.lastEventAt = 0;
  if (clearRuns) {
    for (const athlete of queue.athletes) athlete.runs = [];
  }
  saveQueue(queue);
  return queue;
}

export function jumpToAthlete(queue, athleteId) {
  const index = queue.athletes.findIndex((row) => row.id === athleteId);
  if (index < 0) return { ok: false };
  queue.cursor = index;
  saveQueue(queue);
  return { ok: true, cursor: index };
}
