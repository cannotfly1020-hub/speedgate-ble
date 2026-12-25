import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let fails = 0;

function check(cond, message) {
  if (!cond) {
    fails += 1;
    console.error(`FAIL ${message}`);
  }
}

function memoryStorage(seed = {}) {
  const data = { ...seed };
  return {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = String(value);
    },
    dump() {
      return { ...data };
    },
  };
}

const athletes = [
  { id: "a1", name: "山田", bib: "7", number: "7", runs: [] },
  { id: "a2", name: "佐藤", bib: "8", number: "8", runs: [] },
  { id: "a3", name: "鈴木", bib: "9", number: "9", runs: [] },
];

async function loadQueue(tag) {
  return import(`${pathToFileURL(join(root, "js/queue.js")).href}?${tag}`);
}

function seedStore(extra = {}) {
  const store = memoryStorage({
    "speedgate-ble-athletes-v1": JSON.stringify(athletes),
    ...extra,
  });
  globalThis.localStorage = store;
  return store;
}

async function testLegacyQueueV1() {
  const store = seedStore({
    "speedgate-ble-queue-v1": JSON.stringify({
      cursor: 1,
      undoStack: [],
      lastSeq: 4,
      lastEventAt: 10,
      activeIds: ["a1", "a2", "a3"],
    }),
  });
  const queueApi = await loadQueue("legacy");
  const queue = queueApi.createQueue();
  check(queue.cursor === 1, "legacy cursor stays 1");
  check(queue.cursorByLane.A === 1 && queue.cursorByLane.B == null, "missing cursorByLane becomes A=cursor B=null");
  check(queue.nowIdByLane.A === "a2" && queue.nowIdByLane.B == null, "legacy NOW is Sato and B unused");
  check(queueApi.currentAthlete(queue).id === "a2", "lane omitted currentAthlete is A");
  check(queueApi.nextAthlete(queue).id === "a3", "lane omitted nextAthlete is A+1");
  check(store.getItem("speedgate-ble-queue-v1") != null, "legacy key remains readable");
}

async function testSingleLaneAdvanceAndGuest() {
  seedStore();
  const queueApi = await loadQueue("single");
  const queue = queueApi.createQueue();
  check(queueApi.currentAthlete(queue).id === "a1", "single lane starts at first athlete");
  const recorded = queueApi.recordQueueRun(queue, { result: "finish", elapsedMs: 1200, mode: "lap" });
  check(recorded.ok && recorded.athlete.id === "a1", "lane omitted record uses A NOW");
  check(queue.cursor === 1, "single lane finish advances one athlete");
  check(queueApi.currentAthlete(queue).id === "a2", "NOW moves to next athlete");
  check(queue.cursorByLane.B == null, "B stays unused in single lane");

  const guestStore = memoryStorage({
    "speedgate-ble-athletes-v1": JSON.stringify([]),
    "speedgate-ble-queue-v1": JSON.stringify({ cursor: 0, activeIds: [] }),
  });
  globalThis.localStorage = guestStore;
  const guestApi = await loadQueue("guest");
  const guestQueue = guestApi.createQueue();
  check(guestApi.currentAthlete(guestQueue).id === "guest", "empty roster keeps guest NOW");
  const guestRun = guestApi.recordQueueRun(guestQueue, { result: "finish", elapsedMs: 900, mode: "lap" });
  check(guestRun.ok && guestRun.athlete.id === "guest", "guest finish still records");
}

async function testDualFinishIndependence() {
  seedStore();
  const queueApi = await loadQueue("dual");
  const queue = queueApi.createQueue();
  const assignedB = queueApi.ensureLaneAssigned(queue, "B");
  check(assignedB && assignedB.id === "a2", "B takes the next free athlete");
  check(queueApi.currentAthlete(queue, "A").id === "a1", "A NOW stays Yamada");
  check(queueApi.occupiedAthleteIds(queue).has("a1") && queueApi.occupiedAthleteIds(queue).has("a2"), "occupied NOW ids are split");

  const finishA = queueApi.recordQueueRun(queue, { result: "finish", elapsedMs: 1100, mode: "lap", athleteId: "a1" }, "A");
  check(finishA.ok && finishA.athlete.id === "a1", "A finish records A NOW");
  check(queueApi.currentAthlete(queue, "B").id === "a2", "A finish does not move B NOW");
  check(queueApi.currentAthlete(queue, "A").id === "a3", "A advances to the next free athlete");

  const finishB = queueApi.recordQueueRun(queue, { result: "finish", elapsedMs: 1300, mode: "lap", athleteId: "a2" }, "B");
  check(finishB.ok && finishB.athlete.id === "a2", "B finish records B NOW");
  check(finishA.athlete.id !== finishB.athlete.id, "simultaneous finishes bind different athlete ids");
  const yamada = queue.roster.find((row) => row.id === "a1");
  const sato = queue.roster.find((row) => row.id === "a2");
  check(yamada.runs.length === 1 && sato.runs.length === 1, "each athlete keeps only their lane result");
}

async function testSkipUndoGuardAndReload() {
  const store = seedStore();
  const queueApi = await loadQueue("ops");
  const queue = queueApi.createQueue();
  const assignedB = queueApi.jumpToAthlete(queue, "a3", "B");
  check(assignedB.ok === true, "B can take Suzuki while A holds Yamada");
  const blocked = queueApi.jumpToAthlete(queue, "a3", "A");
  check(blocked.ok === false && blocked.reason === "occupied", "A cannot jump onto B NOW");
  const skipped = queueApi.moveCursor(queue, 1, "A");
  check(skipped.ok === true, "A skip succeeds onto a free athlete");
  check(queueApi.currentAthlete(queue, "A").id === "a2", "A skip moves A to Sato");
  check(queueApi.currentAthlete(queue, "B").id === "a3", "A skip does not move B NOW");
  queueApi.moveCursor(queue, -1, "A");
  check(queueApi.currentAthlete(queue, "A").id === "a1", "A prev returns to Yamada");
  check(queueApi.currentAthlete(queue, "B").id === "a3", "A prev does not move B NOW");

  queueApi.recordQueueRun(queue, { result: "finish", elapsedMs: 1000, mode: "lap", athleteId: "a1", historyId: "hA" }, "A");
  queueApi.recordQueueRun(queue, { result: "finish", elapsedMs: 1400, mode: "lap", athleteId: "a3", historyId: "hB" }, "B");
  const bNow = queueApi.currentAthlete(queue, "B") && queueApi.currentAthlete(queue, "B").id;
  const bRuns = queue.roster.find((row) => row.id === "a3").runs.length;

  const undone = queueApi.undoLastRun(queue, "A");
  check(undone.ok && undone.undone.lane === "A", "undo A removes only A latest");
  check(queue.roster.find((row) => row.id === "a3").runs.length === bRuns, "undo A leaves B runs");
  check((queueApi.currentAthlete(queue, "B") && queueApi.currentAthlete(queue, "B").id) === bNow, "undo A leaves B NOW");

  queueApi.saveQueue(queue);
  const saved = JSON.parse(store.getItem("speedgate-ble-queue-v1"));
  check(saved.cursorByLane && saved.nowIdByLane, "saved queue keeps lane NOW fields");
  check(Object.keys(store.dump()).includes("speedgate-ble-queue-v1"), "storage key stays queue-v1");

  const reloadedApi = await loadQueue("reload");
  const reloaded = reloadedApi.createQueue();
  check(reloaded.cursorByLane.A === queue.cursorByLane.A, "reload restores A cursor");
  check(reloaded.cursorByLane.B === queue.cursorByLane.B, "reload restores B cursor");
  check(reloaded.nowIdByLane.A === queue.nowIdByLane.A, "reload restores A NOW id");
  check(reloaded.nowIdByLane.B === queue.nowIdByLane.B, "reload restores B NOW id");
}

async function testQueueBoardCopy() {
  seedStore();
  const queueApi = await loadQueue("board-single");
  const queue = queueApi.createQueue();
  const single = queueApi.formatQueueBoard(queue, { bConnected: false });
  check(single.now === "NOW: 山田 #7（1本目）", "single lane NOW keeps legacy copy");
  check(single.next === "NEXT: 佐藤", "single lane NEXT keeps legacy copy");
  check(queueApi.isDualLaneDisplay(queue, false) === false, "B disconnected and unassigned stays single lane");

  const guestStore = memoryStorage({
    "speedgate-ble-athletes-v1": JSON.stringify([]),
    "speedgate-ble-queue-v1": JSON.stringify({ cursor: 0, activeIds: [] }),
  });
  globalThis.localStorage = guestStore;
  const guestApi = await loadQueue("board-guest");
  const guestQueue = guestApi.createQueue();
  const guestBoard = guestApi.formatQueueBoard(guestQueue, { bConnected: false });
  check(guestBoard.now === "NOW: 未指定（1本目）", "guest NOW keeps single lane copy");
  check(guestBoard.next === "NEXT: —", "guest NEXT stays empty");

  seedStore();
  const dualApi = await loadQueue("board-dual");
  const dual = dualApi.createQueue();
  dualApi.ensureLaneAssigned(dual, "B");
  const dualBoard = dualApi.formatQueueBoard(dual, { bConnected: true });
  check(dualBoard.now === "NOW: A: 山田 #7（1本目） / B: 佐藤 #8（1本目）", "dual NOW lists both lanes");
  check(dualBoard.next.includes("A: 佐藤（割当済/重複不可）→ 鈴木"), "A NEXT marks B NOW as blocked");
  check(dualBoard.next.includes("B: 鈴木"), "B NEXT shows the next free athlete");

  seedStore();
  const connectedApi = await loadQueue("board-connected");
  const connectedQueue = connectedApi.createQueue();
  const connectedOnly = connectedApi.formatQueueBoard(connectedQueue, { bConnected: true });
  check(connectedOnly.now.includes("B: 未割当"), "connected but unassigned B shows fallback");

  seedStore();
  const splitApi = await loadQueue("board-split");
  const splitQueue = splitApi.createQueue();
  splitApi.ensureLaneAssigned(splitQueue, "B");
  const splitBoard = splitApi.formatQueueBoard(splitQueue, { bConnected: true, gateMode: "split_gate" });
  check(splitBoard.now === "NOW: A: 山田 #7（1本目） / B: ゴールゲート", "split NOW marks A athlete and B goal gate");
  check(splitBoard.next === "NEXT: 佐藤", "split NEXT follows A only");
  const dualAgain = splitApi.formatQueueBoard(splitQueue, { bConnected: true });
  check(dualAgain.now === "NOW: A: 山田 #7（1本目） / B: 佐藤 #8（1本目）", "dual_lane board stays unchanged without split flag");
}

async function testSplitGateQueueRecordAndUndo() {
  seedStore();
  const queueApi = await loadQueue("split-record");
  const queue = queueApi.createQueue();
  queueApi.ensureLaneAssigned(queue, "B");
  const bCursor = queue.cursorByLane.B;
  const bNow = queue.nowIdByLane.B;
  const recorded = queueApi.recordSplitGateRun(queue, {
    result: "finish",
    elapsedMs: 1234,
    mode: "lap",
    athleteId: "a1",
    seq: 2,
  });
  check(recorded.ok && recorded.athlete.id === "a1", "split finish records the start athlete on A");
  check(queue.cursorByLane.A === 2, "split finish advances A to the next free athlete");
  check(queue.cursorByLane.B === bCursor && queue.nowIdByLane.B === bNow, "split finish does not consume B cursor");
  check(queue.undoStack.length === 1 && queue.undoStack[0].lane === "A", "split finish pushes one A undo entry");
  const undone = queueApi.undoLastRun(queue, "A");
  check(undone.ok && undone.undone.athleteId === "a1", "one undo restores the split athlete");
  check(queue.cursor === 0 && queue.nowIdByLane.A === "a1", "undo returns A NOW to the start athlete");
  check(queue.cursorByLane.B === bCursor && queue.nowIdByLane.B === bNow, "undo leaves B cursor unused");
  check(queue.roster.find((row) => row.id === "a1").runs.length === 0, "undo removes the split run");
}

async function testSplitGateDualLaneReturn() {
  seedStore();
  const queueApi = await loadQueue("split-return");
  const queue = queueApi.createQueue();
  queueApi.recordSplitGateRun(queue, { result: "finish", elapsedMs: 1100, mode: "lap", athleteId: "a1" });
  check(queueApi.currentAthlete(queue, "A").id === "a2", "after split A NOW is Sato");
  check(queue.cursorByLane.B == null, "split without B assignment keeps B unused");
  const assignedB = queueApi.ensureLaneAssigned(queue, "B");
  check(assignedB && assignedB.id === "a1", "returning to dual_lane can assign B independently");
  const finishB = queueApi.recordQueueRun(queue, { result: "finish", elapsedMs: 1400, mode: "lap", athleteId: "a1" }, "B");
  check(finishB.ok && finishB.athlete.id === "a1", "dual_lane B finish still records B NOW");
  check(queueApi.currentAthlete(queue, "A").id === "a2", "B finish after split return does not move A");
  const board = queueApi.formatQueueBoard(queue, { bConnected: true });
  check(board.now.startsWith("NOW: A:"), "dual_lane board returns after split");
}

await testLegacyQueueV1();
await testSingleLaneAdvanceAndGuest();
await testDualFinishIndependence();
await testSkipUndoGuardAndReload();
await testQueueBoardCopy();
await testSplitGateQueueRecordAndUndo();
await testSplitGateDualLaneReturn();

if (fails) {
  console.error(`${fails} failed`);
  process.exit(1);
}
console.log("ok");
