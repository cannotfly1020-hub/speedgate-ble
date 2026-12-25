import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ble = await import(pathToFileURL(join(root, "js/ble.js")).href);
const laneSeq = await import(pathToFileURL(join(root, "js/lane-seq.js")).href);

let fails = 0;

function check(cond, message) {
  if (!cond) {
    fails += 1;
    console.error(`FAIL ${message}`);
  }
}

function fakeRx(log) {
  return {
    properties: { writeWithoutResponse: true },
    async writeValueWithoutResponse(bytes) {
      log.push(new TextDecoder().decode(bytes));
    },
    async writeValue(bytes) {
      log.push(new TextDecoder().decode(bytes));
    },
  };
}

ble.resetBleForTest();

check(ble.SERVICE === "7a1e0001-5b3c-4d8e-9f21-6c0a4b8d2e10", "service uuid unchanged");
check(ble.TX === "7a1e0002-5b3c-4d8e-9f21-6c0a4b8d2e10", "tx uuid unchanged");
check(ble.RX === "7a1e0003-5b3c-4d8e-9f21-6c0a4b8d2e10", "rx uuid unchanged");

check(ble.normalizeLane("A") === "A", "lane A");
check(ble.normalizeLane(" b ") === "B", "lane b trimmed");
check(ble.normalizeLane("", "B") === "B", "empty uses fallback");
check(ble.normalizeLane(null) === "A", "null uses default A");
check(ble.normalizeLane("C", "B") === "B", "invalid uses fallback");
check(ble.normalizeLane("C", "Z") === "A", "invalid fallback becomes A");

const events = [];
ble.setNotifyListener((msg) => events.push(msg));

const beamA = ble.ingestNotify('{"t":100,"seq":1}', "A");
check(beamA.lane === "A", "missing lane falls back to slot A");
check(beamA.seqStatus === "ok", "first A seq ok");

const beamB = ble.ingestNotify('{"t":110,"seq":1,"lane":"b"}', "A");
check(beamB.lane === "B", "payload lane overrides slot");
check(beamB.seqStatus === "ok", "B seq 1 independent of A");

const dupA = ble.ingestNotify('{"t":120,"seq":1}', "A");
check(dupA.seqStatus === "duplicate", "A duplicate seq");
check(ble.getLaneState("B").lastSeq === 1, "A duplicate does not change B");

const gapA = ble.ingestNotify('{"t":140,"seq":3}', "A");
check(gapA.seqStatus === "gap", "A gap detected");
check(ble.getLaneState("A").lastSeq === 3, "A lastSeq advances on gap");

const reorderB = ble.ingestNotify('{"t":130,"seq":0,"lane":"B"}', "B");
check(reorderB.seqStatus === "reorder", "B reorder detected");
check(ble.getLaneState("B").lastSeq === 1, "B lastSeq stays on reorder");

const legacyBeam = ble.ingestNotify('{"ev":"beam","clear":true,"t":9}', "A");
check(legacyBeam.lane === "A" && legacyBeam.ev === "beam", "legacy beam json still parses");
const boot = ble.ingestNotify('{"ev":"boot"}', "A");
check(boot.lane === "A" && boot.ev === "boot", "boot json still parses");
const bad = ble.ingestNotify("{", "B");
check(bad.parseError === true && bad.lane === "B", "parse error keeps slot lane");

const writesA = [];
const writesB = [];
ble.attachTestSlot("A", { rxChar: fakeRx(writesA), connected: true });
ble.attachTestSlot("B", { rxChar: fakeRx(writesB), connected: true });

const onlyB = await ble.sendCommand("PING", { lane: "b" });
check(onlyB.B.ok === true && onlyB.A.skipped === true, "lane command writes only B");
check(writesB.join(",") === "PING" && writesA.length === 0, "A not written for B command");

ble.attachTestSlot("A", { rxChar: fakeRx(writesA), connected: false });
const both = await ble.sendCommand("STOP");
check(both.A.ok === false && both.A.reason === "not-connected", "disconnected A reported");
check(both.B.ok === true, "B still sends when A is down");
check(writesB.includes("STOP"), "B received STOP");

ble.attachTestSlot("A", { rxChar: fakeRx(writesA), connected: true });
await ble.writeCmd("BEEP");
check(writesA.includes("BEEP"), "legacy writeCmd uses lane A");
check(ble.isConnected() === true, "legacy isConnected follows A");

ble.attachTestSlot("B", { rxChar: null, connected: false });
check(ble.isLaneConnected("B") === false, "B can disconnect independently");
check(ble.isConnected() === true, "A stays connected when B drops");

ble.resetBleForTest();
const alt = [];
ble.setNotifyListener((msg) => alt.push(msg));
const a1 = ble.ingestNotify('{"t":1,"seq":1}', "A");
const b1 = ble.ingestNotify('{"t":2,"seq":1,"lane":"B"}', "B");
const a2 = ble.ingestNotify('{"t":3,"seq":2}', "A");
const b2 = ble.ingestNotify('{"t":4,"seq":2,"lane":"B"}', "B");
check(a1.seqStatus === "ok" && b1.seqStatus === "ok", "alternating first seq ok on both lanes");
check(a2.seqStatus === "ok" && b2.seqStatus === "ok", "alternating second seq ok on both lanes");
check(ble.getLaneState("A").lastSeq === 2 && ble.getLaneState("B").lastSeq === 2, "A/B lastSeq stay independent");

const appSeq = laneSeq.createLastSeqByLane();
const mockA1 = laneSeq.applyLaneEvent(appSeq, { t: 1, seq: 1 });
const mockB1 = laneSeq.applyLaneEvent(appSeq, { t: 2, seq: 1, lane: "B" });
const mockA2 = laneSeq.applyLaneEvent(appSeq, { t: 3, seq: 2 });
const mockB2 = laneSeq.applyLaneEvent(appSeq, { t: 4, seq: 2, lane: "B" });
check(mockA1.dropped === false && mockB1.dropped === false, "app accepts alternating first seq");
check(mockA2.dropped === false && mockB2.dropped === false, "app accepts alternating second seq");
check(appSeq.A === 2 && appSeq.B === 2, "app lastSeqByLane tracks A/B independently");
check(mockA1.lane === "A" && mockA2.lane === "A", "lane-less json is treated as A");

const bleApp = laneSeq.createLastSeqByLane();
check(laneSeq.applyLaneEvent(bleApp, a1).dropped === false, "ble A seq 1 accepted by app");
check(laneSeq.applyLaneEvent(bleApp, b1).dropped === false, "ble B seq 1 accepted by app");
check(laneSeq.applyLaneEvent(bleApp, a2).dropped === false, "ble A seq 2 accepted by app");
check(laneSeq.applyLaneEvent(bleApp, b2).dropped === false, "ble B seq 2 accepted by app");
check(bleApp.A === 2 && bleApp.B === 2, "app prefers ble status on alternating seq");

const dupAApp = ble.ingestNotify('{"t":9,"seq":2}', "A");
const dupAResult = laneSeq.applyLaneEvent(bleApp, dupAApp);
check(dupAApp.seqStatus === "duplicate", "ble marks A duplicate");
check(dupAResult.dropped === true && dupAResult.toast.includes("レーン A"), "app drops A duplicate with toast");
check(bleApp.A === 2 && bleApp.B === 2, "A duplicate does not change B");

check(laneSeq.resolveSeqStatus(appSeq.A, 2, "duplicate") === "duplicate", "ble duplicate status wins");
check(laneSeq.shouldDropSeq("duplicate") === true, "duplicate is dropped");
check(laneSeq.shouldDropSeq("gap") === false, "gap is kept");
check(laneSeq.normalizeLane(undefined, "A") === "A", "missing lane is A");

ble.ingestNotify('{"t":5,"seq":3,"lane":"A"}', "A");
ble.ingestNotify('{"t":6,"seq":3,"lane":"B"}', "B");
laneSeq.applyLaneEvent(appSeq, { t: 5, seq: 3, lane: "A" });
laneSeq.applyLaneEvent(appSeq, { t: 6, seq: 3, lane: "B" });
ble.resetLaneSeq("A");
laneSeq.applyLaneEvent(appSeq, { ev: "boot" });
check(ble.getLaneState("A").lastSeq == null, "boot reset clears only A in ble");
check(ble.getLaneState("B").lastSeq === 3, "boot reset leaves B seq");
check(appSeq.A == null && appSeq.B === 3, "app lastSeqByLane boot clears only A");
const afterBootA = ble.ingestNotify('{"t":7,"seq":1}', "A");
const afterBootB = ble.ingestNotify('{"t":8,"seq":3,"lane":"B"}', "B");
check(afterBootA.seqStatus === "ok", "A seq restarts after boot");
check(afterBootB.seqStatus === "duplicate", "B duplicate still detected after A boot");
check(laneSeq.applyLaneEvent(appSeq, afterBootA).dropped === false, "app accepts A seq restart after boot");
check(laneSeq.applyLaneEvent(appSeq, afterBootB).dropped === true, "app still drops B duplicate after A boot");
check(appSeq.A === 1 && appSeq.B === 3, "one-sided boot does not disturb the other lane");

const bootB = laneSeq.createLastSeqByLane();
bootB.A = 4;
bootB.B = 7;
laneSeq.applyLaneEvent(bootB, { ev: "boot", lane: "B" });
check(bootB.A === 4 && bootB.B == null, "B boot leaves A seq");

if (fails) {
  console.error(`${fails} failed`);
  process.exit(1);
}
console.log("ok");
