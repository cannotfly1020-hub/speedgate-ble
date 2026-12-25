import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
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

class FakeAudioContext {
  constructor(options = {}) {
    this.state = options.state || "suspended";
    this.currentTime = 0;
    this.destination = {};
    this.resumeImpl = options.resumeImpl;
    this.oscCount = 0;
  }

  async resume() {
    if (this.resumeImpl) return this.resumeImpl(this);
    this.state = "running";
  }

  createOscillator() {
    this.oscCount += 1;
    const osc = {
      type: "sine",
      frequency: { setValueAtTime() {} },
      connect() {},
      start() {},
      stop() {},
    };
    return osc;
  }

  createGain() {
    return {
      gain: {
        setValueAtTime() {},
        exponentialRampToValueAtTime() {},
      },
      connect() {},
    };
  }
}

async function loadAudio(tag) {
  const url = `${pathToFileURL(join(root, "js/audio.js")).href}?${tag}`;
  return import(url);
}

async function testMutePersistence() {
  const store = memoryStorage();
  globalThis.localStorage = store;
  const audio = await loadAudio("mute-a");
  check(audio.isMuted() === false, "mute default off");
  audio.setMuted(true);
  check(store.getItem("speedgate-ble-audio-v1") === "1", "mute saved as 1");
  const reloaded = await loadAudio("mute-b");
  check(reloaded.isMuted() === true, "mute persists across reload");
  reloaded.setMuted(false);
  check(store.getItem("speedgate-ble-audio-v1") === "0", "unmute saved as 0");
}

async function testAudioSuccessAndFailure() {
  globalThis.localStorage = memoryStorage();

  globalThis.AudioContext = class extends FakeAudioContext {
    constructor() {
      super({ state: "suspended" });
    }
  };
  const okAudio = await loadAudio("ok");
  const started = await okAudio.playStartCue();
  check(started.ok === true, "start cue succeeds when resume reaches running");
  const goal = await okAudio.playGoalCue();
  check(goal.ok === true, "goal cue succeeds when context is running");

  globalThis.AudioContext = class extends FakeAudioContext {
    constructor() {
      super({
        state: "suspended",
        resumeImpl: async () => {
          throw new Error("blocked");
        },
      });
    }
  };
  const resumeFail = await loadAudio("resume-fail");
  const resumeResult = await resumeFail.playStartCue();
  check(resumeResult.ok === false, "resume failure is not success");
  check(resumeResult.reason === "resume-failed", "resume failure reason");

  globalThis.AudioContext = class extends FakeAudioContext {
    constructor() {
      super({
        state: "suspended",
        resumeImpl: async () => {},
      });
    }
  };
  const stuck = await loadAudio("not-running");
  const stuckResult = await stuck.playGoalCue();
  check(stuckResult.ok === false, "suspended after resume is not success");
  check(stuckResult.reason === "not-running", "not-running reason");

  delete globalThis.AudioContext;
  delete globalThis.webkitAudioContext;
  const missing = await loadAudio("unsupported");
  const missingResult = await missing.playStartCue();
  check(missingResult.ok === false, "missing AudioContext is not success");
  check(missingResult.reason === "unsupported", "unsupported reason");
}

async function testCueGuardsAndGuidance() {
  const cue = await import(pathToFileURL(join(root, "js/cue.js")).href);
  check(cue.isStartCueGuarded(1000, 400) === true, "guard blocks within 800ms");
  check(cue.isStartCueGuarded(1300, 400) === false, "guard allows after 800ms");
  check(cue.isStartCueGuarded(100, 0) === false, "first cue is not guarded");

  check(
    cue.isMeasurementInProgress("lap", { startT: 10, done: false, foul: false }) === true,
    "lap after start is measuring",
  );
  check(
    cue.isMeasurementInProgress("lap", { startT: null, done: false, foul: false }) === false,
    "lap before start is idle",
  );
  check(
    cue.isMeasurementInProgress("sprint", { armed: true, goT: 20, done: false, foul: false }) === true,
    "sprint after GO is measuring",
  );

  const measuringDetail = "スタート。次の通過がゴールです。";
  const measuring = cue.isMeasurementInProgress("lap", { startT: 1, done: false, foul: false });
  const nextDetail = measuring ? measuringDetail : "スタート合図を鳴らしました。";
  check(nextDetail === measuringDetail, "measurement guidance stays intact while measuring");

  const app = readFileSync(join(root, "js/app.js"), "utf8");
  const startFn = app.slice(app.indexOf("async function onStartCue"), app.indexOf("function onToggleMute"));
  check(!startFn.includes("ui.detail"), "onStartCue does not write measurement detail");
  check(startFn.includes("showToast") || startFn.includes("reportCueStatus"), "onStartCue reports via toast or cue status");
  check(app.includes("playGoalCue()"), "goal cue is still triggered");
  check(app.includes("goal cue failed") || app.includes("鳴らせませんでした"), "goal failure is reported");
}

await testMutePersistence();
await testAudioSuccessAndFailure();
await testCueGuardsAndGuidance();

if (fails) {
  console.error(`${fails} failed`);
  process.exit(1);
}
console.log("ok");
