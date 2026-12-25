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
import {
  athleteBestMs,
  athleteLastRun,
  createQueue,
  currentAthlete,
  jumpToAthlete,
  moveCursor,
  nextAthlete,
  recordQueueRun,
  refreshQueueAthletes,
  rememberBeamEvent,
  resetQueue,
  setActiveIds,
  shouldIgnoreBeamEvent,
  undoLastRun,
} from "./queue.js";
import {
  isMuted,
  playGoalCue,
  playStartCue,
  toggleMuted,
  unlockAudio,
} from "./audio.js";
import {
  START_CUE_GUARD_MS,
  cueStatusMessage,
  isStartCueGuarded,
} from "./cue.js";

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
  historyCount: document.getElementById("historyCount"),
  chart: document.getElementById("trendChart"),
  chartNote: document.getElementById("chartNote"),
  queueNow: document.getElementById("queueNow"),
  queueNext: document.getElementById("queueNext"),
  queueMeta: document.getElementById("queueMeta"),
  queuePrev: document.getElementById("queuePrev"),
  queueUndo: document.getElementById("queueUndo"),
  queueSkip: document.getElementById("queueSkip"),
  queueReset: document.getElementById("queueReset"),
  memberOpen: document.getElementById("memberOpen"),
  memberSheet: document.getElementById("memberSheet"),
  memberList: document.getElementById("memberList"),
  memberAllOn: document.getElementById("memberAllOn"),
  memberAllOff: document.getElementById("memberAllOff"),
  memberApply: document.getElementById("memberApply"),
  startCue: document.getElementById("startCue"),
  audioMute: document.getElementById("audioMute"),
  cueStatus: document.getElementById("cueStatus"),
  sprintCueNote: document.getElementById("sprintCueNote"),
  toast: document.getElementById("toast"),
};

let mode = "lap";
let run = freshRun();
let bleConnected = false;
let beamClear = null;
let wakeLock = null;
let queue = createQueue();
let toastTimer = 0;
let draftActiveIds = queue.activeIds.slice();
let lastStartCueAt = 0;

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

function showToast(text) {
  ui.toast.textContent = text;
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), 2200);
}

function cueFeedback() {
  if (navigator.vibrate) navigator.vibrate(40);
}

function renderMuteButton() {
  const muted = isMuted();
  ui.audioMute.textContent = muted ? "音 OFF" : "音 ON";
  ui.audioMute.setAttribute("aria-pressed", muted ? "true" : "false");
}

function renderSprintCueNote() {
  const sprint = mode === "sprint";
  ui.sprintCueNote.hidden = !sprint;
  ui.startCue.title = sprint ? "本体カウントダウン優先。画面のスタート合図は補助です。" : "スタート合図";
}

function reportCueStatus(text) {
  ui.cueStatus.textContent = text;
  showToast(text);
}

async function onStartCue() {
  const now = Date.now();
  if (isStartCueGuarded(now, lastStartCueAt, START_CUE_GUARD_MS)) return;
  lastStartCueAt = now;
  const result = await playStartCue();
  const text = cueStatusMessage(result, "start");
  reportCueStatus(text);
  if (!result.ok) log(result.reason === "muted" ? "start cue muted" : `start cue failed: ${result.reason}`);
}

async function announceGoalCue() {
  const result = await playGoalCue();
  if (result.ok) {
    ui.cueStatus.textContent = cueStatusMessage(result, "goal");
    return;
  }
  const text = cueStatusMessage(result, "goal");
  log(result.reason === "muted" ? "goal cue muted" : `goal cue failed: ${result.reason}`);
  if (result.reason !== "muted") reportCueStatus(text);
  else ui.cueStatus.textContent = text;
}

function onToggleMute() {
  toggleMuted();
  renderMuteButton();
  unlockAudio();
}

function renderQueue() {
  const athlete = currentAthlete(queue);
  const upcoming = nextAthlete(queue);
  if (!athlete) {
    ui.queueNow.textContent = "NOW: 完了";
    ui.queueNext.textContent = "NEXT: —";
  } else {
    const runNo = (athlete.runs ? athlete.runs.length : 0) + 1;
    const number = athlete.number || athlete.bib;
    ui.queueNow.textContent = `NOW: ${athlete.name}${number ? " #" + number : ""}（${runNo}本目）`;
    ui.queueNext.textContent = upcoming ? `NEXT: ${upcoming.name}` : "NEXT: —";
  }
  const focus = athlete || queue.athletes[Math.max(0, queue.cursor - 1)] || queue.athletes[0];
  const last = athleteLastRun(focus);
  const best = athleteBestMs(focus);
  const lastText = !last ? "—" : last.result === "foul" ? "F" : formatSec(last.elapsedMs);
  const bestText = best == null ? "—" : formatSec(best);
  ui.queueMeta.textContent = `直前 ${lastText}　ベスト ${bestText}`;
  ui.queuePrev.disabled = queue.cursor <= 0;
  ui.queueUndo.disabled = queue.undoStack.length === 0;
  ui.queueSkip.disabled = queue.cursor >= queue.athletes.length;
  if (athlete && ui.athleteSelect.value !== athlete.id) ui.athleteSelect.value = athlete.id;
}

function renderMemberList() {
  ui.memberList.innerHTML = "";
  if (!queue.roster.length) {
    ui.memberList.textContent = "登録選手がいません。全員OFFと同じく未指定で計測します。";
    return;
  }
  const active = new Set(draftActiveIds);
  for (const athlete of queue.roster) {
    const button = document.createElement("button");
    button.type = "button";
    const on = active.has(athlete.id);
    button.className = on ? "on" : "";
    button.textContent = `${athlete.name}${athlete.number ? " #" + athlete.number : ""}`;
    const state = document.createElement("span");
    state.textContent = on ? "出席" : "欠席";
    button.append(state);
    button.addEventListener("click", () => {
      if (active.has(athlete.id)) active.delete(athlete.id);
      else active.add(athlete.id);
      draftActiveIds = [...active];
      renderMemberList();
    });
    ui.memberList.append(button);
  }
}

function fillAthleteSelects() {
  const athletes = loadAthletes();
  const current = ui.athleteSelect.value || (currentAthlete(queue) && currentAthlete(queue).id) || GUEST_ID;
  const filter = ui.filterAthlete.value || "all";
  ui.athleteSelect.innerHTML = "";
  for (const athlete of queue.athletes) {
    const option = document.createElement("option");
    option.value = athlete.id;
    option.textContent = athlete.id === GUEST_ID ? "ゲスト（未指定）" : athleteLabel(athlete);
    ui.athleteSelect.append(option);
  }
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
    const filterOption = document.createElement("option");
    filterOption.value = athlete.id;
    filterOption.textContent = athleteLabel(athlete);
    ui.filterAthlete.append(filterOption);
  }
  ui.athleteSelect.value = [...ui.athleteSelect.options].some((opt) => opt.value === current)
    ? current
    : (ui.athleteSelect.options[0] && ui.athleteSelect.options[0].value) || GUEST_ID;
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
  refreshQueueAthletes(queue);
  fillAthleteSelects();
  ui.athleteSelect.value = result.athlete.id;
  jumpToAthlete(queue, result.athlete.id);
  draftActiveIds = queue.activeIds.slice();
  renderQueue();
  ui.detail.textContent = `${athleteLabel(result.athlete)} を追加しました。`;
}

function onDeleteAthlete() {
  const result = deleteAthlete(ui.athleteSelect.value);
  if (!result.ok) {
    ui.detail.textContent = "削除する選手を選んでください。";
    return;
  }
  refreshQueueAthletes(queue);
  fillAthleteSelects();
  draftActiveIds = queue.activeIds.slice();
  renderAll();
  ui.detail.textContent = "選手を削除しました。過去の記録はそのまま残ります。";
}

function renderStats(rows) {
  const stats = computeStats(rows);
  if (ui.historyCount) ui.historyCount.textContent = `件数 ${rows.length}`;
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
  renderQueue();
}

function pushHistory(result, elapsedMs, laps, seq) {
  const athlete = currentAthlete(queue) || selectedAthlete(ui.athleteSelect.value);
  const saved = appendHistory({
    athleteId: athlete.id,
    athleteName: athlete.name,
    mode,
    distanceM: currentDistance(),
    result,
    elapsedMs,
    laps: laps || [],
  });
  const queued = recordQueueRun(queue, {
    result,
    elapsedMs,
    mode,
    distanceM: currentDistance(),
    historyId: saved && saved.id,
    seq,
  });
  renderAll();
  return queued;
}

function prepareNextRun() {
  run = freshRun();
  ui.reset.classList.remove("primary");
  syncWakeLock();
}

function markFoul() {
  if (run.foul) return;
  run.foul = true;
  run.done = true;
  ui.phase.textContent = "フライング";
  ui.detail.textContent = "合図の前にビームが切れました。スキップか再計測できます。";
  showTime(0);
  pushHistory("foul", 0, []);
  log("sprint foul");
  ui.reset.classList.add("primary");
  cueFeedback();
  syncWakeLock();
}

function onLapBeam(t, seq) {
  if (!currentAthlete(queue)) {
    ui.detail.textContent = "順番は完了しています。戻るか順番リセットしてください。";
    return;
  }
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
    const queued = pushHistory("finish", split, run.laps.slice(), seq);
    const nextName = queued.complete ? "完了" : (currentAthlete(queue) && currentAthlete(queue).name) || "—";
    ui.detail.textContent = `ゴール ${formatSec(split)} (${formatMs(split)})。NEXT: ${nextName}`;
    log(`lap finish ${split} ms`);
    cueFeedback();
    announceGoalCue();
    prepareNextRun();
    ui.phase.textContent = queued.complete ? "完了" : "スタート→ゴール待機";
    return;
  }
  ui.detail.textContent = "計測済みです。次を測るには計測リセットを押してください。";
}

function onSprintBeam(t, seq) {
  if (!run.armed || run.foul || run.done) return;
  if (!currentAthlete(queue)) {
    ui.detail.textContent = "順番は完了しています。戻るか順番リセットしてください。";
    return;
  }
  if (run.goT == null) {
    markFoul();
    return;
  }
  const elapsed = t - run.goT;
  run.done = true;
  showTime(elapsed);
  ui.phase.textContent = "ゴール";
  const queued = pushHistory("finish", elapsed, [], seq);
  const nextName = queued.complete ? "完了" : (currentAthlete(queue) && currentAthlete(queue).name) || "—";
  ui.detail.textContent = `スプリント ${formatSec(elapsed)} (${formatMs(elapsed)})。NEXT: ${nextName}`;
  log(`sprint ${elapsed} ms`);
  cueFeedback();
  announceGoalCue();
  prepareNextRun();
  ui.phase.textContent = queued.complete ? "完了" : "スプリント待機";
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
    const recordable = mode === "sprint" ? Boolean(run.armed && !run.foul && !run.done) : run.startT != null && !run.done;
    const gate = shouldIgnoreBeamEvent(queue, msg.seq, { recordable });
    if (gate.ignore) {
      log(`ignore beam seq=${msg.seq} (${gate.reason})`);
      return;
    }
    rememberBeamEvent(queue, msg.seq, { recordable });
    if (mode === "sprint") onSprintBeam(msg.t, msg.seq);
    else onLapBeam(msg.t, msg.seq);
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
  renderSprintCueNote();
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

function onQueuePrev() {
  if (!moveCursor(queue, -1).ok) return;
  prepareNextRun();
  renderQueue();
  ui.detail.textContent = "順番を1つ戻しました。記録は残しています。";
}

function onQueueSkip() {
  if (!moveCursor(queue, 1).ok) return;
  prepareNextRun();
  renderQueue();
  ui.detail.textContent = currentAthlete(queue) ? "記録せずに次の選手へ進みました。" : "順番が完了しました。";
}

function onQueueUndo() {
  const result = undoLastRun(queue);
  if (!result.ok) return;
  if (result.undone.run && result.undone.run.historyId) deleteHistoryItem(result.undone.run.historyId);
  prepareNextRun();
  renderAll();
  const timeText = result.undone.run.result === "foul" ? "フライング" : formatSec(result.undone.run.elapsedMs);
  showToast(`${result.undone.athleteName}の ${timeText} を取消`);
  ui.detail.textContent = `${result.undone.athleteName} の直前記録を取り消しました。`;
}

function onQueueReset() {
  if (!confirm("順番と取消履歴だけをリセットしますか？参加メンバーと選手の記録は残します。")) return;
  resetQueue(queue, { clearRuns: false });
  prepareNextRun();
  renderQueue();
  ui.detail.textContent = "順番を先頭に戻しました。参加メンバーはそのままです。";
}

function onMemberOpen() {
  draftActiveIds = queue.activeIds.slice();
  ui.memberSheet.hidden = !ui.memberSheet.hidden;
  if (!ui.memberSheet.hidden) renderMemberList();
}

function onMemberAll(on) {
  draftActiveIds = on ? queue.roster.map((row) => row.id) : [];
  renderMemberList();
}

function onMemberApply() {
  setActiveIds(queue, draftActiveIds);
  fillAthleteSelects();
  prepareNextRun();
  renderQueue();
  ui.detail.textContent = queue.athletes[0] && queue.athletes[0].id === GUEST_ID && queue.roster.length
    ? "全員OFFのため、未指定で計測します。"
    : "今日の参加メンバーで順番を組み直しました。";
}

function onAthleteSelectChange() {
  if (!jumpToAthlete(queue, ui.athleteSelect.value).ok) {
    renderQueue();
    return;
  }
  prepareNextRun();
  renderQueue();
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
ui.athleteSelect.addEventListener("change", onAthleteSelectChange);
ui.filterAthlete.addEventListener("change", renderAll);
ui.filterMode.addEventListener("change", renderAll);
ui.queuePrev.addEventListener("click", onQueuePrev);
ui.queueUndo.addEventListener("click", onQueueUndo);
ui.queueSkip.addEventListener("click", onQueueSkip);
ui.queueReset.addEventListener("click", onQueueReset);
ui.memberOpen.addEventListener("click", onMemberOpen);
ui.memberAllOn.addEventListener("click", () => onMemberAll(true));
ui.memberAllOff.addEventListener("click", () => onMemberAll(false));
ui.memberApply.addEventListener("click", onMemberApply);
ui.startCue.addEventListener("click", () => { onStartCue(); });
ui.audioMute.addEventListener("click", onToggleMute);
document.addEventListener("pointerdown", () => { unlockAudio(); }, { once: true });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
fillAthleteSelects();
renderAll();
renderMemberList();
renderMuteButton();
renderSprintCueNote();
setConnected(false);
showTime(0);

window.speedgateMockNotify = (msg) => handleNotify(msg);
