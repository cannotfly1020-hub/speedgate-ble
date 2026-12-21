import {
  connect,
  disconnect,
  isConnected,
  setConnectionListener,
  setLogListener,
  setNotifyListener,
  writeCmd,
} from "./ble.js";
import { renderChart } from "./chart.js";
import {
  GUEST_ID,
  addAthlete,
  appendHistory,
  athleteLabel,
  clearHistory,
  computeStats,
  deleteAthlete,
  deleteHistoryItem,
  exportCsv,
  filteredHistory,
  loadHistory,
  loadAthletes,
  selectedAthlete,
} from "./storage.js";

const ui = {
  link: document.getElementById("link"),
  beamStatus: document.getElementById("beamStatus"),
  phase: document.getElementById("phase"),
  time: document.getElementById("time"),
  detail: document.getElementById("detail"),
  history: document.getElementById("history"),
  log: document.getElementById("log"),
  connect: document.getElementById("connect"),
  disconnect: document.getElementById("disconnect"),
  beep: document.getElementById("beep"),
  sprint: document.getElementById("sprint"),
  reset: document.getElementById("reset"),
  csv: document.getElementById("csv"),
  clearHistory: document.getElementById("clearHistory"),
  modeLap: document.getElementById("modeLap"),
  modeSprint: document.getElementById("modeSprint"),
  athleteSelect: document.getElementById("athleteSelect"),
  athleteName: document.getElementById("athleteName"),
  athleteBib: document.getElementById("athleteBib"),
  athleteAdd: document.getElementById("athleteAdd"),
  athleteDelete: document.getElementById("athleteDelete"),
  distanceM: document.getElementById("distanceM"),
  filterAthlete: document.getElementById("filterAthlete"),
  filterMode: document.getElementById("filterMode"),
  stats: document.getElementById("stats"),
  chart: document.getElementById("trendChart"),
  chartNote: document.getElementById("chartNote"),
};

let mode = "lap";
let run = freshRun();
let bleConnected = false;
let beamClear = null;
let wakeLock = null;

function freshRun() {
  return { mode, startT: null, lastT: null, goT: null, laps: [], armed: false, done: false, foul: false };
}

function log(line) {
  const stamp = new Date().toLocaleTimeString("ja-JP", { hour12: false });
  ui.log.textContent = `${stamp}  ${line}\n` + ui.log.textContent;
}

function setLink(text, kind) {
  ui.link.textContent = text;
  ui.link.className = "status" + (kind ? " " + kind : "");
}

function renderBeamStatus() {
  if (!bleConnected || beamClear == null) {
    ui.beamStatus.textContent = "光軸 —";
    ui.beamStatus.className = "beam idle";
    return;
  }
  if (beamClear) {
    ui.beamStatus.textContent = "受光OK";
    ui.beamStatus.className = "beam ok";
    return;
  }
  ui.beamStatus.textContent = "遮光・ズレ";
  ui.beamStatus.className = "beam bad";
}

function setConnected(on) {
  bleConnected = on;
  if (!on) beamClear = null;
  renderBeamStatus();
  ui.connect.disabled = on;
  ui.disconnect.disabled = !on;
  ui.beep.disabled = !on;
  ui.sprint.disabled = !on || mode !== "sprint";
  syncWakeLock();
}

function formatSec(ms) {
  return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(2)} s`;
}

function formatMs(ms) {
  return `${Math.max(0, Math.round(Number(ms) || 0))} ms`;
}

function showTime(ms) {
  ui.time.textContent = formatSec(ms);
}

function sprintInProgress() {
  return mode === "sprint" && run.armed && !run.done && !run.foul;
}

function shouldHoldWakeLock() {
  return document.visibilityState === "visible" && (bleConnected || sprintInProgress());
}

async function releaseWakeLock() {
  const lock = wakeLock;
  wakeLock = null;
  if (!lock) return;
  try { await lock.release(); } catch { /* すでに解放済みなら無視する */ }
}

async function acquireWakeLock() {
  if (!shouldHoldWakeLock()) return;
  if (!navigator.wakeLock || typeof navigator.wakeLock.request !== "function") return;
  if (wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (!shouldHoldWakeLock()) {
      try { await lock.release(); } catch { /* 取得直後に条件が外れたら戻す */ }
      return;
    }
    wakeLock = lock;
    lock.addEventListener("release", () => {
      if (wakeLock === lock) wakeLock = null;
    });
  } catch {
    wakeLock = null;
  }
}

function syncWakeLock() {
  if (shouldHoldWakeLock()) acquireWakeLock();
  else releaseWakeLock();
}

function currentDistance() {
  const raw = ui.distanceM.value.trim();
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function fillAthleteSelects() {
  const athletes = loadAthletes();
  const current = ui.athleteSelect.value || GUEST_ID;
  const filter = ui.filterAthlete.value || "all";
  ui.athleteSelect.innerHTML = "";
  const guest = document.createElement("option");
  guest.value = GUEST_ID;
  guest.textContent = "ゲスト（未指定）";
  ui.athleteSelect.append(guest);
  ui.filterAthlete.innerHTML = "";
  const all = document.createElement("option");
  all.value = "all";
  all.textContent = "全員";
  ui.filterAthlete.append(all);
  const guestFilter = document.createElement("option");
  guestFilter.value = GUEST_ID;
  guestFilter.textContent = "ゲスト（未指定）";
  ui.filterAthlete.append(guestFilter);
  for (const athlete of athletes) {
    const option = document.createElement("option");
    option.value = athlete.id;
    option.textContent = athleteLabel(athlete);
    ui.athleteSelect.append(option);
    const filterOption = option.cloneNode(true);
    ui.filterAthlete.append(filterOption);
  }
  ui.athleteSelect.value = [...ui.athleteSelect.options].some((opt) => opt.value === current) ? current : GUEST_ID;
  ui.filterAthlete.value = [...ui.filterAthlete.options].some((opt) => opt.value === filter) ? filter : "all";
}

function onAddAthlete() {
  const result = addAthlete(ui.athleteName.value, ui.athleteBib.value);
  if (!result.ok) {
    ui.detail.textContent = "選手名を入れてください。";
    return;
  }
  ui.athleteName.value = "";
  ui.athleteBib.value = "";
  fillAthleteSelects();
  ui.athleteSelect.value = result.athlete.id;
  ui.detail.textContent = `${athleteLabel(result.athlete)} を追加しました。`;
}

function onDeleteAthlete() {
  const result = deleteAthlete(ui.athleteSelect.value);
  if (!result.ok) {
    ui.detail.textContent = "削除する選手を選んでください。";
    return;
  }
  fillAthleteSelects();
  ui.athleteSelect.value = GUEST_ID;
  renderAll();
  ui.detail.textContent = "選手を削除しました。過去の記録はそのまま残ります。";
}

function renderStats(rows) {
  const stats = computeStats(rows);
  if (stats.empty) {
    ui.stats.innerHTML = "ベスト — 平均 — 件数 0";
    return;
  }
  ui.stats.innerHTML = `ベスト <b>${formatSec(stats.best)}</b> (${formatMs(stats.best)})　平均 <b>${formatSec(stats.avg)}</b> (${formatMs(stats.avg)})　件数 <b>${stats.count}</b>`;
}

function renderHistory(rows) {
  ui.history.innerHTML = rows.length ? "" : "<li>まだ記録はありません</li>";
  for (const row of rows) {
    const li = document.createElement("li");
    const left = document.createElement("span");
    const right = document.createElement("span");
    const distance = row.distanceM == null || Number.isNaN(row.distanceM) ? "" : `  ${row.distanceM} m`;
    const msNote = row.result === "foul" || row.elapsedMs == null ? "" : `  (${formatMs(row.elapsedMs)})`;
    left.textContent = `${row.at}  ${row.athleteName}  ${row.mode === "sprint" ? "スプリント" : "スタート→ゴール"}  ${row.result}${distance}${msNote}`;
    right.textContent = row.result === "foul" ? "—" : formatSec(row.elapsedMs);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "削除";
    remove.addEventListener("click", () => {
      deleteHistoryItem(row.id);
      renderAll();
    });
    li.append(left, right, remove);
    ui.history.append(li);
  }
}

function renderAll() {
  const rows = filteredHistory(ui.filterAthlete.value, ui.filterMode.value);
  renderStats(rows);
  renderChart(ui.chart, ui.chartNote, rows);
  renderHistory(rows);
}

function pushHistory(result, elapsedMs, laps) {
  const athlete = selectedAthlete(ui.athleteSelect.value);
  appendHistory({
    athleteId: athlete.id,
    athleteName: athlete.name,
    mode,
    distanceM: currentDistance(),
    result,
    elapsedMs,
    laps: laps || [],
  });
  renderAll();
}

function markFoul() {
  if (run.foul) return;
  run.foul = true;
  run.done = true;
  ui.phase.textContent = "フライング";
  ui.detail.textContent = "合図の前にビームが切れました。";
  showTime(0);
  pushHistory("foul", 0, []);
  log("sprint foul");
  ui.reset.classList.add("primary");
  syncWakeLock();
}

function onLapBeam(t) {
  if (run.startT == null) {
    run.startT = t;
    run.lastT = t;
    ui.phase.textContent = "計測中";
    ui.detail.textContent = "スタート。次の通過がゴールです。";
    showTime(0);
    return;
  }
  const split = t - run.lastT;
  run.lastT = t;
  if (!run.done) {
    run.done = true;
    run.laps.push(split);
    showTime(split);
    ui.phase.textContent = "ゴール";
    ui.detail.textContent = `ゴール ${formatSec(split)} (${formatMs(split)})。次を測るには計測リセットを押してください。`;
    pushHistory("finish", split, run.laps.slice());
    log(`lap finish ${split} ms`);
    ui.reset.classList.add("primary");
    return;
  }
  ui.detail.textContent = "計測済みです。次を測るには計測リセットを押してください。";
}

function onSprintBeam(t) {
  if (!run.armed || run.foul || run.done) return;
  if (run.goT == null) {
    markFoul();
    return;
  }
  const elapsed = t - run.goT;
  run.done = true;
  showTime(elapsed);
  ui.phase.textContent = "ゴール";
  ui.detail.textContent = `スプリント ${formatSec(elapsed)} (${formatMs(elapsed)})`;
  pushHistory("finish", elapsed, []);
  log(`sprint ${elapsed} ms`);
  ui.reset.classList.add("primary");
  syncWakeLock();
}

function handleNotify(msg) {
  if (msg.parseError) {
    ui.detail.textContent = "JSON を解釈できません。MTU 不足で途中までしか届いていない可能性があります。";
    return;
  }
  if (msg.ev === "pong") {
    ui.detail.textContent = `疎通 OK  t=${msg.t}`;
    return;
  }
  if (msg.ev === "beep") return;
  if (msg.ev === "tick") {
    ui.phase.textContent = String(msg.n);
    ui.detail.textContent = "カウントダウン";
    showTime(0);
    syncWakeLock();
    return;
  }
  if (msg.ev === "go") {
    run.goT = msg.t;
    run.armed = true;
    ui.phase.textContent = "GO";
    ui.detail.textContent = "合図。通過で停止します。";
    showTime(0);
    syncWakeLock();
    return;
  }
  if (msg.ev === "foul") {
    if (run.foul) return;
    markFoul();
    return;
  }
  if (msg.ev === "stop") {
    run = freshRun();
    showTime(0);
    ui.phase.textContent = "スプリント待機";
    ui.detail.textContent = "スプリントを中止しました。";
    syncWakeLock();
    return;
  }
  if (msg.ev === "beam") {
    beamClear = Boolean(msg.clear);
    renderBeamStatus();
    return;
  }
  if (typeof msg.t === "number" && typeof msg.seq === "number") {
    if (mode === "sprint") onSprintBeam(msg.t);
    else onLapBeam(msg.t);
  }
}

function handleConnection(state) {
  if (state.phase === "selecting") {
    setLink(state.text);
    return;
  }
  if (state.connected) {
    setConnected(true);
    setLink(state.text, state.kind);
    return;
  }
  setConnected(false);
  beamClear = null;
  renderBeamStatus();
  setLink(state.text, state.kind);
  if (state.detail) {
    ui.detail.textContent = state.detail;
  }
}

async function onConnect() {
  try {
    await connect();
  } catch (err) {
    if (err && err.code === "NO_BLUETOOTH") {
      setLink("このブラウザは Web Bluetooth 非対応", "bad");
      ui.detail.textContent = "Android の Chrome か Mac の Chrome で開いてください。iPhone の Chrome は Web Bluetooth に対応していません。";
      return;
    }
    if (err && err.code === "INSECURE") {
      setLink("安全な接続が必要", "bad");
      ui.detail.textContent = "file:// ではなく http://127.0.0.1 か HTTPS で開いてください。";
    }
  }
}

async function resetRun({ sendStop = mode === "sprint" } = {}) {
  run = freshRun();
  showTime(0);
  ui.phase.textContent = mode === "sprint" ? "スプリント待機" : "スタート→ゴール待機";
  ui.detail.textContent = "計測をリセットしました。履歴はそのままです。";
  ui.reset.classList.remove("primary");
  syncWakeLock();
  if (isConnected() && sendStop) {
    try { await writeCmd("STOP"); } catch (err) { log(String(err)); }
  }
}

function setMode(next) {
  const prevMode = mode;
  mode = next;
  ui.modeLap.classList.toggle("active", mode === "lap");
  ui.modeSprint.classList.toggle("active", mode === "sprint");
  ui.sprint.disabled = !isConnected() || mode !== "sprint";
  resetRun({ sendStop: prevMode === "sprint" });
}

function onExportCsv() {
  if (!exportCsv()) ui.detail.textContent = "記録がありません";
}

function onClearHistory() {
  if (!loadHistory().length) {
    ui.detail.textContent = "記録がありません";
    return;
  }
  if (!confirm("履歴をすべて消去しますか？")) return;
  clearHistory();
  renderAll();
  ui.detail.textContent = "履歴をすべて消去しました。";
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") releaseWakeLock();
  else syncWakeLock();
});

setLogListener(log);
setNotifyListener(handleNotify);
setConnectionListener(handleConnection);

ui.connect.addEventListener("click", onConnect);
ui.disconnect.addEventListener("click", disconnect);
ui.beep.addEventListener("click", () => writeCmd("BEEP").catch((err) => log(String(err))));
ui.sprint.addEventListener("click", async () => {
  run = freshRun();
  run.armed = true;
  ui.phase.textContent = "3";
  ui.detail.textContent = "カウントダウンを開始します。";
  syncWakeLock();
  try { await writeCmd("SPRINT"); }
  catch (err) { log(String(err)); }
});
ui.reset.addEventListener("click", () => { resetRun(); });
ui.csv.addEventListener("click", onExportCsv);
ui.clearHistory.addEventListener("click", onClearHistory);
ui.modeLap.addEventListener("click", () => setMode("lap"));
ui.modeSprint.addEventListener("click", () => setMode("sprint"));
ui.athleteAdd.addEventListener("click", onAddAthlete);
ui.athleteDelete.addEventListener("click", onDeleteAthlete);
ui.filterAthlete.addEventListener("change", renderAll);
ui.filterMode.addEventListener("change", renderAll);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
fillAthleteSelects();
renderAll();
setConnected(false);
showTime(0);
