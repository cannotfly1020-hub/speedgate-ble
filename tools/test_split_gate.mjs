import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const split = await import(pathToFileURL(join(root, "js/split-gate.js")).href);

let fails = 0;

function check(cond, message) {
  if (!cond) {
    fails += 1;
    console.error(`FAIL ${message}`);
  }
}

check(split.normalizeGateMode(undefined) === "dual_lane", "default gate mode is dual_lane");
check(split.normalizeGateMode("split_gate") === "split_gate", "explicit split_gate is kept");
check(split.isSplitGateActive("dual_lane", "lap") === false, "dual_lane lap is not split");
check(split.isSplitGateActive("split_gate", "lap") === true, "split_gate lap is active");
check(split.isSplitGateActive("split_gate", "sprint") === false, "sprint does not use split routing");
check(split.SPLIT_GATE_TIMEOUT_MS === 60000, "timeout is 60 seconds");

let session = split.createSplitSession();
const earlyB = split.applySplitBeam(session, { lane: "B", recvMs: 100, espT: 9, seq: 1 });
check(earlyB.action === "ignore-b", "B without start is ignored");
check(!split.isSplitRunning(earlyB.session), "ignored B leaves session idle");

const start = split.applySplitBeam(earlyB.session, {
  lane: "A",
  recvMs: 1000,
  espT: 5000,
  seq: 1,
  athleteId: "a1",
});
check(start.action === "start" && start.session.athleteId === "a1", "A pass starts and pins athlete");
check(start.session.startRecvMs === 1000 && start.session.startEspT === 5000, "start keeps receive time and ESP t");

const extraA = split.applySplitBeam(start.session, {
  lane: "A",
  recvMs: 1200,
  espT: 5200,
  seq: 2,
  athleteId: "a1",
});
check(extraA.action === "ignore-a", "second A while running is ignored");
check(extraA.session.startRecvMs === 1000, "ignored A keeps original start receive time");

const finish = split.applySplitBeam(extraA.session, {
  lane: "B",
  recvMs: 1450,
  espT: 12,
  seq: 1,
});
check(finish.action === "finish", "B after start finishes");
check(finish.elapsedMs === 450, "elapsed uses receive-time delta, not ESP t");
check(finish.athleteId === "a1", "finish keeps start athlete");
check(!split.isSplitRunning(finish.session), "finish clears the session");

session = split.createSplitSession();
const started = split.applySplitBeam(session, {
  lane: "A",
  recvMs: 0,
  espT: 100,
  seq: 1,
  athleteId: "a2",
});
const timed = split.timeoutSplitSession(started.session, 60000);
check(timed.expired === true && !split.isSplitRunning(timed.session), "A-only session expires at 60s");
const restart = split.applySplitBeam(timed.session, {
  lane: "A",
  recvMs: 60010,
  espT: 200,
  seq: 2,
  athleteId: "a2",
});
check(restart.action === "start" && restart.session.startRecvMs === 60010, "next A after timeout is a new start");

const lateB = split.applySplitBeam(started.session, {
  lane: "B",
  recvMs: 60000,
  espT: 1,
  seq: 2,
});
check(lateB.action === "timeout-ignore-b", "B after timeout does not finish");
check(!split.isSplitRunning(lateB.session), "timeout B leaves session idle");

const timeoutThenA = split.applySplitBeam(started.session, {
  lane: "A",
  recvMs: 60000,
  espT: 300,
  seq: 3,
  athleteId: "a2",
});
check(timeoutThenA.action === "timeout-start", "A at timeout becomes a new start");
check(timeoutThenA.session.athleteId === "a2", "timeout restart pins current A athlete");

if (fails) {
  console.error(`${fails} failed`);
  process.exit(1);
}
console.log("ok");
