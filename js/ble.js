export const SERVICE = "7a1e0001-5b3c-4d8e-9f21-6c0a4b8d2e10";
export const TX = "7a1e0002-5b3c-4d8e-9f21-6c0a4b8d2e10";
export const RX = "7a1e0003-5b3c-4d8e-9f21-6c0a4b8d2e10";

const LANE_IDS = ["A", "B"];

let notifyListener = () => {};
let connectionListener = () => {};
let logListener = () => {};

function emptySlot(lane) {
  return {
    lane,
    device: null,
    server: null,
    txChar: null,
    rxChar: null,
    connected: false,
    lastSeq: null,
    seenSeqs: new Set(),
    onDisconnected: null,
    onNotify: null,
  };
}

const lanes = {
  A: emptySlot("A"),
  B: emptySlot("B"),
};

const lastSeqByLane = {
  A: null,
  B: null,
};

export function normalizeLane(raw, fallbackLane = "A") {
  const fallbackText = fallbackLane == null ? "" : String(fallbackLane).trim().toUpperCase();
  const fallback = fallbackText === "A" || fallbackText === "B" ? fallbackText : "A";
  if (raw == null) return fallback;
  const text = String(raw).trim().toUpperCase();
  if (text === "A" || text === "B") return text;
  return fallback;
}

export function setNotifyListener(handler) {
  notifyListener = typeof handler === "function" ? handler : () => {};
}

export function setConnectionListener(handler) {
  connectionListener = typeof handler === "function" ? handler : () => {};
}

export function setLogListener(handler) {
  logListener = typeof handler === "function" ? handler : () => {};
}

export function isConnected() {
  return Boolean(lanes.A.connected && lanes.A.rxChar);
}

export function isLaneConnected(lane) {
  const slot = lanes[normalizeLane(lane)];
  return Boolean(slot.connected && slot.rxChar);
}

export function getLaneState(lane) {
  const slot = lanes[normalizeLane(lane)];
  return {
    lane: slot.lane,
    connected: slot.connected,
    lastSeq: slot.lastSeq,
    seenSeqs: Array.from(slot.seenSeqs),
  };
}

function log(line) {
  logListener(line);
}

function emitConnection(state) {
  connectionListener(state);
}

function slotOf(lane) {
  return lanes[normalizeLane(lane)];
}

function clearSlot(slot) {
  if (slot.device && slot.onDisconnected) {
    slot.device.removeEventListener("gattserverdisconnected", slot.onDisconnected);
  }
  if (slot.txChar && slot.onNotify) {
    slot.txChar.removeEventListener("characteristicvaluechanged", slot.onNotify);
  }
  slot.device = null;
  slot.server = null;
  slot.txChar = null;
  slot.rxChar = null;
  slot.connected = false;
  slot.onDisconnected = null;
  slot.onNotify = null;
}

function judgeSeq(lane, seq) {
  const slot = lanes[lane];
  const last = lastSeqByLane[lane];
  let status = "ok";
  if (slot.seenSeqs.has(seq) || (last != null && seq === last)) status = "duplicate";
  else if (last != null && seq < last) status = "reorder";
  else if (last != null && seq > last + 1) status = "gap";
  slot.seenSeqs.add(seq);
  if (status !== "duplicate" && status !== "reorder") {
    lastSeqByLane[lane] = seq;
    slot.lastSeq = seq;
  }
  return status;
}

export function ingestNotify(raw, slotLane) {
  const fallbackLane = normalizeLane(slotLane, "A");
  const text = String(raw == null ? "" : raw).replace(/\0/g, "").trim();
  log("RX " + text);
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    const failed = { parseError: true, raw: text, lane: fallbackLane };
    notifyListener(failed);
    return failed;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    const failed = { parseError: true, raw: text, lane: fallbackLane };
    notifyListener(failed);
    return failed;
  }
  const lane = normalizeLane(msg.lane, fallbackLane);
  const event = { ...msg, lane };
  if (typeof msg.seq === "number" && Number.isFinite(msg.seq)) {
    event.seqStatus = judgeSeq(lane, msg.seq);
  }
  notifyListener(event);
  return event;
}

function decodeNotifyValue(value) {
  return new TextDecoder().decode(value).replace(/\0/g, "").trim();
}

export function onNotify(event) {
  const slotLane = event && event.target && event.target.__speedgateLane
    ? event.target.__speedgateLane
    : "A";
  ingestNotify(decodeNotifyValue(event.target.value), slotLane);
}

function bindSlotHandlers(slot) {
  slot.onDisconnected = () => {
    clearSlot(slot);
    emitConnection({
      phase: "disconnected",
      text: "切断",
      kind: "bad",
      connected: false,
      lane: slot.lane,
    });
    log("disconnected " + slot.lane);
  };
  slot.onNotify = (event) => {
    ingestNotify(decodeNotifyValue(event.target.value), slot.lane);
  };
  slot.device.addEventListener("gattserverdisconnected", slot.onDisconnected);
  slot.txChar.addEventListener("characteristicvaluechanged", slot.onNotify);
}

async function writeSlot(slot, text) {
  if (!slot.rxChar) throw new Error("未接続");
  const bytes = new TextEncoder().encode(text);
  if (slot.rxChar.properties && slot.rxChar.properties.writeWithoutResponse) {
    await slot.rxChar.writeValueWithoutResponse(bytes);
  } else {
    await slot.rxChar.writeValue(bytes);
  }
  log("TX " + slot.lane + " " + text);
}

export async function sendCommand(cmd, { lane } = {}) {
  const requested = lane == null || lane === "" ? null : normalizeLane(lane);
  const result = {};
  for (const id of LANE_IDS) {
    const slot = lanes[id];
    if (requested && id !== requested) {
      result[id] = { ok: false, skipped: true, reason: "other-lane" };
      continue;
    }
    if (!slot.connected || !slot.rxChar) {
      result[id] = { ok: false, skipped: !requested, reason: "not-connected" };
      continue;
    }
    try {
      await writeSlot(slot, cmd);
      result[id] = { ok: true };
    } catch (err) {
      result[id] = {
        ok: false,
        reason: err && err.message ? err.message : String(err),
      };
    }
  }
  return result;
}

export async function writeCmd(text) {
  if (!isConnected()) throw new Error("未接続");
  await writeSlot(lanes.A, text);
}

function bluetoothOrThrow() {
  if (!navigator.bluetooth) {
    const error = new Error("このブラウザは Web Bluetooth 非対応");
    error.code = "NO_BLUETOOTH";
    throw error;
  }
  if (!window.isSecureContext) {
    const error = new Error("安全な接続が必要");
    error.code = "INSECURE";
    throw error;
  }
}

export async function connectLane(lane) {
  const slot = slotOf(lane);
  bluetoothOrThrow();
  emitConnection({ phase: "selecting", text: "選択中", lane: slot.lane });
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ name: "SpeedGate-BLE" }, { services: [SERVICE] }],
      optionalServices: [SERVICE],
    });
    const other = lanes[slot.lane === "A" ? "B" : "A"];
    if (other.device && other.device === device) {
      throw new Error("同じ機器は片方のレーンにだけ接続できます");
    }
    if (slot.device && slot.device.gatt && slot.device.gatt.connected) {
      slot.device.gatt.disconnect();
    }
    clearSlot(slot);
    slot.device = device;
    slot.server = await device.gatt.connect();
    const service = await slot.server.getPrimaryService(SERVICE);
    slot.txChar = await service.getCharacteristic(TX);
    slot.rxChar = await service.getCharacteristic(RX);
    slot.txChar.__speedgateLane = slot.lane;
    bindSlotHandlers(slot);
    await slot.txChar.startNotifications();
    slot.connected = true;
    emitConnection({
      phase: "connected",
      text: "接続中",
      kind: "ok",
      connected: true,
      lane: slot.lane,
    });
    log("connected " + slot.lane + " " + (device.name || ""));
    await writeSlot(slot, "PING");
  } catch (err) {
    clearSlot(slot);
    emitConnection({
      phase: "failed",
      text: "接続失敗",
      kind: "bad",
      connected: false,
      lane: slot.lane,
      detail: err && err.message ? err.message : String(err),
    });
    log("connect error " + slot.lane + " " + (err && err.message ? err.message : String(err)));
    throw err;
  }
}

export async function connect() {
  return connectLane("A");
}

export function disconnectLane(lane) {
  const slot = slotOf(lane);
  if (slot.device && slot.device.gatt && slot.device.gatt.connected) {
    slot.device.gatt.disconnect();
  }
  clearSlot(slot);
  emitConnection({ phase: "idle", text: "未接続", connected: false, lane: slot.lane });
}

export function disconnect() {
  disconnectLane("A");
}

export function attachTestSlot(lane, { rxChar = null, connected = true } = {}) {
  const slot = slotOf(lane);
  slot.rxChar = rxChar;
  slot.connected = Boolean(connected && rxChar);
  return getLaneState(slot.lane);
}

export function resetLaneSeq(lane) {
  const id = normalizeLane(lane, "A");
  lanes[id].lastSeq = null;
  lanes[id].seenSeqs = new Set();
  lastSeqByLane[id] = null;
  return id;
}

export function resetBleForTest() {
  for (const id of LANE_IDS) {
    clearSlot(lanes[id]);
    resetLaneSeq(id);
  }
}
