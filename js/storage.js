export const STORE = "speedgate-ble-history-v1";
export const ATHLETE_STORE = "speedgate-ble-athletes-v1";
export const HISTORY_LIMIT = 500;
export const GUEST_ID = "guest";
export const GUEST_NAME = "未指定";

export function loadAthletes() {
  try {
    const rows = JSON.parse(localStorage.getItem(ATHLETE_STORE) || "[]");
    return Array.isArray(rows) ? rows.filter((row) => row && row.id && row.name).map((row) => ({
      ...row,
      bib: String(row.bib || row.number || "").trim(),
      number: String(row.number || row.bib || "").trim(),
      runs: Array.isArray(row.runs) ? row.runs : [],
    })) : [];
  } catch {
    return [];
  }
}

export function saveAthletes(rows) {
  localStorage.setItem(ATHLETE_STORE, JSON.stringify(rows));
}

export function athleteLabel(athlete) {
  return athlete.bib ? `${athlete.name} (#${athlete.bib})` : athlete.name;
}

export function selectedAthlete(id) {
  const athleteId = id || GUEST_ID;
  if (athleteId === GUEST_ID) return { id: GUEST_ID, name: GUEST_NAME };
  return loadAthletes().find((row) => row.id === athleteId) || { id: GUEST_ID, name: GUEST_NAME };
}

export function addAthlete(name, bib) {
  const trimmed = String(name || "").trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const athletes = loadAthletes();
  const number = String(bib || "").trim();
  const athlete = {
    id: "a" + Date.now().toString(36),
    name: trimmed,
    bib: number,
    number,
    runs: [],
  };
  athletes.push(athlete);
  saveAthletes(athletes);
  return { ok: true, athlete };
}

export function deleteAthlete(id) {
  if (!id || id === GUEST_ID) return { ok: false, reason: "guest" };
  const athletes = loadAthletes().filter((row) => row.id !== id);
  saveAthletes(athletes);
  return { ok: true };
}

function makeHistoryId() {
  return "h" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function normalizeRow(row) {
  const distance = row.distanceM;
  return {
    ...row,
    id: row.id || makeHistoryId(),
    athleteId: row.athleteId || GUEST_ID,
    athleteName: row.athleteName || GUEST_NAME,
    distanceM: distance == null || distance === "" ? null : Number(distance),
  };
}

export function loadHistory() {
  let rows = [];
  try {
    rows = JSON.parse(localStorage.getItem(STORE) || "[]");
  } catch {
    rows = [];
  }
  if (!Array.isArray(rows)) rows = [];
  let changed = false;
  const normalized = rows.map((row) => {
    const next = normalizeRow(row || {});
    if (!row || row.id !== next.id || row.athleteId !== next.athleteId || row.athleteName !== next.athleteName || row.distanceM !== next.distanceM) {
      changed = true;
    }
    return next;
  });
  if (changed) localStorage.setItem(STORE, JSON.stringify(normalized.slice(0, HISTORY_LIMIT)));
  return normalized;
}

export function saveHistory(rows) {
  localStorage.setItem(STORE, JSON.stringify(rows.slice(0, HISTORY_LIMIT)));
}

export function filteredHistory(athlete, modeFilter) {
  const athleteId = athlete || "all";
  const mode = modeFilter || "all";
  return loadHistory().filter((row) => {
    if (athleteId !== "all" && row.athleteId !== athleteId) return false;
    if (mode !== "all" && row.mode !== mode) return false;
    return true;
  });
}

export function validRows(rows) {
  return rows.filter((row) => row.result !== "foul" && row.elapsedMs != null && Number.isFinite(Number(row.elapsedMs)));
}

export function computeStats(rows) {
  const valid = validRows(rows);
  if (!valid.length) return { empty: true, best: null, avg: null, count: 0 };
  const times = valid.map((row) => Number(row.elapsedMs));
  return {
    empty: false,
    best: Math.min(...times),
    avg: Math.round(times.reduce((sum, value) => sum + value, 0) / times.length),
    count: valid.length,
  };
}

export function appendHistory(entry) {
  const rows = loadHistory();
  rows.unshift({
    id: makeHistoryId(),
    at: new Date().toLocaleString("ja-JP", { hour12: false }),
    athleteId: entry.athleteId,
    athleteName: entry.athleteName,
    mode: entry.mode,
    distanceM: entry.distanceM,
    result: entry.result,
    elapsedMs: entry.result === "foul" ? null : Math.round(entry.elapsedMs),
    laps: entry.laps || [],
  });
  saveHistory(rows);
  return rows[0];
}

export function deleteHistoryItem(id) {
  if (!id) return loadHistory();
  const rows = loadHistory().filter((row) => row.id !== id);
  saveHistory(rows);
  return rows;
}

export function clearHistory() {
  saveHistory([]);
  return [];
}

function csvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

export function exportCsv() {
  const rows = loadHistory();
  if (!rows.length) return false;
  const lines = ["at,athleteName,mode,distanceM,result,elapsedMs,laps"];
  for (const row of rows) {
    const laps = (row.laps || []).join(" ");
    lines.push([
      row.at,
      row.athleteName,
      row.mode,
      row.distanceM ?? "",
      row.result,
      row.elapsedMs ?? "",
      laps,
    ].map(csvCell).join(","));
  }
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "speedgate-ble.csv";
  a.click();
  URL.revokeObjectURL(a.href);
  return true;
}
