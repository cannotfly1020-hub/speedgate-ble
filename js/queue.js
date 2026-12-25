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

export function normalizeLane(raw, fallback = "A") {
  const fallbackText = fallback == null ? "" : String(fallback).trim().toUpperCase();
  const fallbackLane = fallbackText === "A" || fallbackText === "B" ? fallbackText : "A";
  if (raw == null) return fallbackLane;
  const text = String(raw).trim().toUpperCase();
  if (text === "A" || text === "B") return text;
  return fallbackLane;
}

function loadQueueState() {
  try {
    const raw = JSON.parse(localStorage.getItem(QUEUE_STORE) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function clampCursor(cursor, length) {
  const value = Number.isInteger(cursor) ? cursor : 0;
  return Math.max(0, Math.min(value, length));
}

function resolveCursorByLane(saved, cursor, length) {
  const raw = saved.cursorByLane && typeof saved.cursorByLane === "object"
    ? saved.cursorByLane
    : { A: cursor, B: null };
  const laneA = Number.isInteger(raw.A) ? raw.A : cursor;
  const laneB = raw.B == null ? null : (Number.isInteger(raw.B) ? clampCursor(raw.B, length) : null);
  return {
    A: clampCursor(laneA, length),
    B: laneB,
  };
}

function athleteAt(queue, cursor) {
  if (cursor == null || cursor >= queue.athletes.length) return null;
  return queue.athletes[cursor] || null;
}

function laneCursor(queue, lane) {
  const id = normalizeLane(lane, "A");
  if (id === "A") return queue.cursor;
  if (!queue.cursorByLane || queue.cursorByLane.B == null) return null;
  return queue.cursorByLane.B;
}

function setLaneCursor(queue, lane, cursor) {
  const id = normalizeLane(lane, "A");
  if (!queue.cursorByLane) queue.cursorByLane = { A: queue.cursor, B: null };
  if (id === "A") {
    queue.cursor = cursor;
    queue.cursorByLane.A = cursor;
  } else {
    queue.cursorByLane.B = cursor;
  }
  syncNowIds(queue);
}

function syncNowIds(queue) {
  const athleteA = athleteAt(queue, queue.cursor);
  const athleteB = athleteAt(queue, queue.cursorByLane && queue.cursorByLane.B);
  queue.nowIdByLane = {
    A: athleteA ? athleteA.id : null,
    B: athleteB ? athleteB.id : null,
  };
  if (!queue.cursorByLane) queue.cursorByLane = { A: queue.cursor, B: null };
  queue.cursorByLane.A = queue.cursor;
}

function resolveNowIdByLane(saved, queue) {
  if (saved.nowIdByLane && typeof saved.nowIdByLane === "object") {
    return {
      A: saved.nowIdByLane.A ?? null,
      B: saved.nowIdByLane.B ?? null,
    };
  }
  const athleteA = athleteAt(queue, queue.cursor);
  const athleteB = athleteAt(queue, queue.cursorByLane && queue.cursorByLane.B);
  return {
    A: athleteA ? athleteA.id : null,
    B: athleteB ? athleteB.id : null,
  };
}

function restoreCursorsFromNowIds(queue) {
  const nowA = queue.nowIdByLane && queue.nowIdByLane.A;
  const nowB = queue.nowIdByLane && queue.nowIdByLane.B;
  if (nowA) {
    const index = queue.athletes.findIndex((row) => row.id === nowA);
    if (index >= 0) queue.cursor = index;
  }
  if (!queue.cursorByLane) queue.cursorByLane = { A: queue.cursor, B: null };
  queue.cursorByLane.A = queue.cursor;
  if (nowB) {
    const index = queue.athletes.findIndex((row) => row.id === nowB);
    queue.cursorByLane.B = index >= 0 && index !== queue.cursor ? index : queue.cursorByLane.B;
  }
  syncNowIds(queue);
}

function saveQueueState(state) {
  localStorage.setItem(QUEUE_STORE, JSON.stringify({
    cursor: state.cursor,
    cursorByLane: state.cursorByLane && typeof state.cursorByLane === "object"
      ? { A: state.cursorByLane.A ?? state.cursor ?? 0, B: state.cursorByLane.B ?? null }
      : { A: state.cursor ?? 0, B: null },
    nowIdByLane: state.nowIdByLane && typeof state.nowIdByLane === "object"
      ? { A: state.nowIdByLane.A ?? null, B: state.nowIdByLane.B ?? null }
      : { A: null, B: null },
    undoStack: state.undoStack,
    lastSeq: state.lastSeq,
    lastSeqByLane: state.lastSeqByLane && typeof state.lastSeqByLane === "object"
      ? { A: state.lastSeqByLane.A ?? null, B: state.lastSeqByLane.B ?? null }
      : { A: state.lastSeq == null ? null : state.lastSeq, B: null },
    lastEventAt: state.lastEventAt,
    lastEventAtByLane: state.lastEventAtByLane && typeof state.lastEventAtByLane === "object"
      ? { A: Number(state.lastEventAtByLane.A) || 0, B: Number(state.lastEventAtByLane.B) || 0 }
      : { A: Number(state.lastEventAt) || 0, B: 0 },
    activeIds: Array.isArray(state.activeIds) ? state.activeIds : [],
  }));
}

function defaultActiveIds(roster) {
  return roster.map((row) => row.id);
}

function resolveActiveIds(savedIds, roster) {
  if (!Array.isArray(savedIds)) return defaultActiveIds(roster);
  const known = new Set(roster.map((row) => row.id));
  return savedIds.filter((id) => known.has(id));
}

function buildActiveAthletes(roster, activeIds) {
  const allowed = new Set(activeIds);
  const active = roster.filter((row) => allowed.has(row.id));
  return active.length ? active : [guestAthlete()];
}

function findAthlete(queue, athleteId) {
  return (queue.roster || []).find((row) => row.id === athleteId)
    || (queue.athletes || []).find((row) => row.id === athleteId)
    || null;
}

function rebuildActiveQueue(queue, preferredId) {
  const keepBId = queue.nowIdByLane && queue.nowIdByLane.B;
  queue.athletes = buildActiveAthletes(queue.roster, queue.activeIds);
  if (preferredId) {
    const index = queue.athletes.findIndex((row) => row.id === preferredId);
    if (index >= 0) {
      queue.cursor = index;
    }
  }
  if (queue.cursor > queue.athletes.length) queue.cursor = queue.athletes.length;
  if (queue.cursor < 0) queue.cursor = 0;
  if (!queue.cursorByLane) queue.cursorByLane = { A: queue.cursor, B: null };
  queue.cursorByLane.A = queue.cursor;
  if (keepBId) {
    const bIndex = queue.athletes.findIndex((row) => row.id === keepBId);
    queue.cursorByLane.B = bIndex >= 0 && queue.athletes[bIndex].id !== preferredId ? bIndex : null;
  } else if (queue.cursorByLane.B != null) {
    queue.cursorByLane.B = clampCursor(queue.cursorByLane.B, queue.athletes.length);
    if (queue.cursorByLane.B === queue.cursor) queue.cursorByLane.B = null;
  }
  syncNowIds(queue);
}

function otherLane(lane) {
  return normalizeLane(lane, "A") === "A" ? "B" : "A";
}

function isOccupiedByOther(queue, athleteId, lane) {
  if (!athleteId) return false;
  const other = currentAthlete(queue, otherLane(lane));
  return Boolean(other && other.id === athleteId);
}

function nextFreeIndex(queue, fromIndex, lane) {
  const otherCursor = laneCursor(queue, otherLane(lane));
  for (let index = fromIndex + 1; index <= queue.athletes.length; index += 1) {
    if (index === queue.athletes.length) return index;
    if (otherCursor != null && index === otherCursor) continue;
    return index;
  }
  return queue.athletes.length;
}

export function loadRoster() {
  return loadAthletes().map(normalizeAthlete);
}

export function persistRoster(roster) {
  saveAthletes((roster || []).filter((row) => row.id !== GUEST_ID).map((row) => ({
    id: row.id,
    name: row.name,
    bib: row.bib || row.number || "",
    number: row.number || row.bib || "",
    runs: row.runs || [],
  })));
}

export function createQueue() {
  const roster = loadRoster();
  const saved = loadQueueState();
  const activeIds = resolveActiveIds(saved.activeIds, roster);
  const athletes = buildActiveAthletes(roster, activeIds);
  const cursor = clampCursor(Number.isInteger(saved.cursor) ? saved.cursor : 0, athletes.length);
  const cursorByLane = resolveCursorByLane(saved, cursor, athletes.length);
  const queue = {
    roster,
    athletes,
    activeIds,
    cursor: cursorByLane.A,
    cursorByLane,
    nowIdByLane: { A: null, B: null },
    undoStack: Array.isArray(saved.undoStack) ? saved.undoStack : [],
    lastSeq: saved.lastSeq == null ? null : saved.lastSeq,
    lastSeqByLane: saved.lastSeqByLane && typeof saved.lastSeqByLane === "object"
      ? { A: saved.lastSeqByLane.A ?? null, B: saved.lastSeqByLane.B ?? null }
      : { A: saved.lastSeq == null ? null : saved.lastSeq, B: null },
    lastEventAt: Number(saved.lastEventAt) || 0,
    lastEventAtByLane: saved.lastEventAtByLane && typeof saved.lastEventAtByLane === "object"
      ? { A: Number(saved.lastEventAtByLane.A) || 0, B: Number(saved.lastEventAtByLane.B) || 0 }
      : { A: Number(saved.lastEventAt) || 0, B: 0 },
  };
  queue.nowIdByLane = resolveNowIdByLane(saved, queue);
  restoreCursorsFromNowIds(queue);
  return queue;
}

export function saveQueue(queue) {
  persistRoster(queue.roster);
  saveQueueState(queue);
}

export function refreshQueueAthletes(queue) {
  const previous = new Map((queue.roster || []).map((row) => [row.id, row]));
  const previousIds = new Set(previous.keys());
  queue.roster = loadRoster().map((row) => {
    const old = previous.get(row.id);
    return old ? { ...row, runs: old.runs || row.runs || [] } : row;
  });
  const known = new Set(queue.roster.map((row) => row.id));
  const kept = (queue.activeIds || []).filter((id) => known.has(id));
  const added = queue.roster.filter((row) => !previousIds.has(row.id)).map((row) => row.id);
  queue.activeIds = kept.concat(added);
  const current = currentAthlete(queue);
  rebuildActiveQueue(queue, current && current.id);
  saveQueue(queue);
  return queue;
}

export function setActiveIds(queue, ids) {
  const current = currentAthlete(queue);
  const known = new Set(queue.roster.map((row) => row.id));
  queue.activeIds = (ids || []).filter((id) => known.has(id));
  rebuildActiveQueue(queue, current && current.id);
  saveQueue(queue);
  return queue;
}

export function toggleActiveId(queue, athleteId) {
  const next = new Set(queue.activeIds || []);
  if (next.has(athleteId)) next.delete(athleteId);
  else next.add(athleteId);
  return setActiveIds(queue, [...next]);
}

export function setAllActive(queue, on) {
  return setActiveIds(queue, on ? defaultActiveIds(queue.roster) : []);
}

export function occupiedAthleteIds(queue) {
  const ids = new Set();
  for (const lane of ["A", "B"]) {
    const athlete = currentAthlete(queue, lane);
    if (athlete) ids.add(athlete.id);
  }
  return ids;
}

export function ensureLaneAssigned(queue, lane = "A") {
  const id = normalizeLane(lane, "A");
  if (id === "A") {
    syncNowIds(queue);
    return currentAthlete(queue, "A");
  }
  const existing = currentAthlete(queue, "B");
  if (existing) return existing;
  const occupied = occupiedAthleteIds(queue);
  const index = queue.athletes.findIndex((row) => !occupied.has(row.id));
  if (index < 0) return null;
  setLaneCursor(queue, "B", index);
  saveQueue(queue);
  return queue.athletes[index];
}

export function currentAthlete(queue, lane = "A") {
  const id = normalizeLane(lane, "A");
  return athleteAt(queue, laneCursor(queue, id));
}

export function nextAthlete(queue, lane = "A") {
  const id = normalizeLane(lane, "A");
  const cursor = laneCursor(queue, id);
  if (cursor == null) return null;
  const other = currentAthlete(queue, otherLane(id));
  for (let index = cursor + 1; index < queue.athletes.length; index += 1) {
    const athlete = queue.athletes[index];
    if (other && athlete.id === other.id) continue;
    return athlete;
  }
  return null;
}

export function immediateNextAthlete(queue, lane = "A") {
  const id = normalizeLane(lane, "A");
  const cursor = laneCursor(queue, id);
  if (cursor == null) return null;
  return athleteAt(queue, cursor + 1);
}

export function isDualLaneDisplay(queue, bConnected = false) {
  const bAssigned = Boolean(queue && queue.cursorByLane && queue.cursorByLane.B != null);
  return Boolean(bConnected || bAssigned);
}

function athleteNowLabel(athlete) {
  if (!athlete) return "完了";
  const runNo = (athlete.runs ? athlete.runs.length : 0) + 1;
  const number = athlete.number || athlete.bib;
  return `${athlete.name}${number ? " #" + number : ""}（${runNo}本目）`;
}

function laneNextLabel(queue, lane) {
  const id = normalizeLane(lane, "A");
  if (laneCursor(queue, id) == null) return "未割当";
  const immediate = immediateNextAthlete(queue, id);
  const free = nextAthlete(queue, id);
  const other = currentAthlete(queue, otherLane(id));
  if (immediate && other && immediate.id === other.id) {
    const blocked = `${immediate.name}（割当済/重複不可）`;
    return free ? `${blocked}→ ${free.name}` : blocked;
  }
  if (free) return free.name;
  if (immediate) return immediate.name;
  return "—";
}

export function formatQueueNow(queue, { bConnected = false, gateMode = "dual_lane" } = {}) {
  const athleteA = currentAthlete(queue, "A");
  if (gateMode === "split_gate") {
    return `NOW: A: ${athleteNowLabel(athleteA)} / B: ゴールゲート`;
  }
  if (!isDualLaneDisplay(queue, bConnected)) {
    return athleteA ? `NOW: ${athleteNowLabel(athleteA)}` : "NOW: 完了";
  }
  const athleteB = currentAthlete(queue, "B");
  const labelB = athleteB ? athleteNowLabel(athleteB) : "未割当";
  return `NOW: A: ${athleteNowLabel(athleteA)} / B: ${labelB}`;
}

export function formatQueueNext(queue, { bConnected = false, gateMode = "dual_lane" } = {}) {
  if (gateMode === "split_gate") {
    const upcoming = immediateNextAthlete(queue, "A");
    return upcoming ? `NEXT: ${upcoming.name}` : "NEXT: —";
  }
  if (!isDualLaneDisplay(queue, bConnected)) {
    const upcoming = nextAthlete(queue, "A");
    return upcoming ? `NEXT: ${upcoming.name}` : "NEXT: —";
  }
  return `NEXT: A: ${laneNextLabel(queue, "A")} / B: ${laneNextLabel(queue, "B")}`;
}

export function formatQueueBoard(queue, options = {}) {
  return {
    now: formatQueueNow(queue, options),
    next: formatQueueNext(queue, options),
  };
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

export function shouldIgnoreBeamEvent(queue, seq, { recordable = false, now = Date.now(), lastSeq, lastEventAt } = {}) {
  const previousSeq = lastSeq !== undefined ? lastSeq : queue.lastSeq;
  const previousAt = lastEventAt !== undefined ? lastEventAt : queue.lastEventAt;
  if (seq != null && previousSeq != null && Number(seq) === Number(previousSeq)) {
    return { ignore: true, reason: "duplicate-seq" };
  }
  if (recordable && previousAt && now - previousAt < DUP_GUARD_MS) {
    return { ignore: true, reason: "duplicate-window" };
  }
  return { ignore: false };
}

export function rememberBeamEvent(queue, seq, { recordable = false, now = Date.now(), lane = "A" } = {}) {
  const id = normalizeLane(lane, "A");
  if (!queue.lastSeqByLane) queue.lastSeqByLane = { A: queue.lastSeq ?? null, B: null };
  if (!queue.lastEventAtByLane) queue.lastEventAtByLane = { A: queue.lastEventAt || 0, B: 0 };
  if (seq != null) {
    queue.lastSeqByLane[id] = seq;
    if (id === "A") queue.lastSeq = seq;
  }
  if (recordable) {
    queue.lastEventAtByLane[id] = now;
    queue.lastEventAt = now;
  }
  saveQueue(queue);
}

export function recordSplitGateRun(queue, run) {
  const athleteId = run && run.athleteId;
  if (!athleteId) return { ok: false, reason: "complete" };
  return recordQueueRun(queue, { ...run, athleteId }, "A");
}

export function recordQueueRun(queue, run, lane = "A") {
  const id = normalizeLane(lane, "A");
  if (id === "B") ensureLaneAssigned(queue, "B");
  const pinnedId = run.athleteId || (queue.nowIdByLane && queue.nowIdByLane[id]);
  const athlete = (pinnedId && findAthlete(queue, pinnedId) && queue.athletes.find((row) => row.id === pinnedId))
    || currentAthlete(queue, id);
  if (!athlete) return { ok: false, reason: "complete" };
  if (isOccupiedByOther(queue, athlete.id, id)) {
    return { ok: false, reason: "occupied", athlete };
  }
  const pinnedIndex = queue.athletes.findIndex((row) => row.id === athlete.id);
  const prevCursor = pinnedIndex >= 0 ? pinnedIndex : laneCursor(queue, id);
  const prevCursorByLane = {
    A: queue.cursor,
    B: queue.cursorByLane ? queue.cursorByLane.B : null,
  };
  const entry = {
    at: run.at || new Date().toLocaleString("ja-JP", { hour12: false }),
    result: run.result,
    elapsedMs: run.result === "foul" ? null : Math.round(run.elapsedMs),
    mode: run.mode,
    distanceM: run.distanceM ?? null,
    historyId: run.historyId || null,
    seq: run.seq ?? null,
    lane: id,
  };
  athlete.runs.push(entry);
  queue.undoStack.push({
    athleteId: athlete.id,
    athleteName: athlete.name,
    prevCursor,
    prevCursorByLane,
    lane: id,
    run: entry,
  });
  if (run.result !== "foul") {
    setLaneCursor(queue, id, nextFreeIndex(queue, prevCursor, id));
  } else {
    syncNowIds(queue);
  }
  saveQueue(queue);
  const cursor = laneCursor(queue, id);
  return {
    ok: true,
    athlete,
    entry,
    prevCursor,
    complete: cursor == null || cursor >= queue.athletes.length,
  };
}

export function moveCursor(queue, delta, lane = "A") {
  const id = normalizeLane(lane, "A");
  if (id === "B" && laneCursor(queue, "B") == null) ensureLaneAssigned(queue, "B");
  const cursor = laneCursor(queue, id);
  if (cursor == null) return { ok: false, reason: "inactive" };
  const next = cursor + delta;
  if (next < 0 || next > queue.athletes.length) return { ok: false };
  const athlete = next < queue.athletes.length ? queue.athletes[next] : null;
  if (athlete && isOccupiedByOther(queue, athlete.id, id)) {
    return { ok: false, reason: "occupied", athlete };
  }
  setLaneCursor(queue, id, next);
  saveQueue(queue);
  return { ok: true, cursor: next };
}

export function undoLastRun(queue, lane = "A") {
  const id = normalizeLane(lane, "A");
  let index = -1;
  for (let i = queue.undoStack.length - 1; i >= 0; i -= 1) {
    const entryLane = normalizeLane(queue.undoStack[i] && queue.undoStack[i].lane, "A");
    if (entryLane === id) {
      index = i;
      break;
    }
  }
  if (index < 0) return { ok: false, reason: "empty" };
  const last = queue.undoStack.splice(index, 1)[0];
  const athlete = findAthlete(queue, last.athleteId);
  if (athlete && athlete.runs.length) {
    const historyId = last.run && last.run.historyId;
    const runIndex = historyId
      ? athlete.runs.findIndex((row) => row && row.historyId === historyId)
      : athlete.runs.length - 1;
    if (runIndex >= 0) athlete.runs.splice(runIndex, 1);
    else athlete.runs.pop();
  }
  const restored = last.prevCursorByLane && typeof last.prevCursorByLane === "object"
    ? (id === "A" ? last.prevCursorByLane.A : last.prevCursorByLane.B)
    : last.prevCursor;
  if (id === "B" && restored == null) {
    if (!queue.cursorByLane) queue.cursorByLane = { A: queue.cursor, B: null };
    queue.cursorByLane.B = null;
    syncNowIds(queue);
  } else {
    setLaneCursor(queue, id, restored == null ? last.prevCursor : restored);
  }
  syncNowIds(queue);
  saveQueue(queue);
  return { ok: true, undone: last };
}

export function resetQueue(queue, { clearRuns = false } = {}) {
  queue.cursor = 0;
  queue.cursorByLane = { A: 0, B: null };
  queue.undoStack = [];
  queue.lastSeq = null;
  queue.lastSeqByLane = { A: null, B: null };
  queue.lastEventAt = 0;
  queue.lastEventAtByLane = { A: 0, B: 0 };
  if (clearRuns) {
    for (const athlete of queue.roster) athlete.runs = [];
    for (const athlete of queue.athletes) athlete.runs = [];
  }
  syncNowIds(queue);
  saveQueue(queue);
  return queue;
}

export function jumpToAthlete(queue, athleteId, lane = "A") {
  const id = normalizeLane(lane, "A");
  const index = queue.athletes.findIndex((row) => row.id === athleteId);
  if (index < 0) return { ok: false };
  if (isOccupiedByOther(queue, athleteId, id)) {
    return { ok: false, reason: "occupied" };
  }
  setLaneCursor(queue, id, index);
  saveQueue(queue);
  return { ok: true, cursor: index };
}
