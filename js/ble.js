export const SERVICE = "7a1e0001-5b3c-4d8e-9f21-6c0a4b8d2e10";
export const TX = "7a1e0002-5b3c-4d8e-9f21-6c0a4b8d2e10";
export const RX = "7a1e0003-5b3c-4d8e-9f21-6c0a4b8d2e10";

let device = null;
let rxChar = null;
let watchedDevice = null;
let watchedTx = null;
let notifyListener = () => {};
let connectionListener = () => {};
let logListener = () => {};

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
  return Boolean(rxChar);
}

function log(line) {
  logListener(line);
}

function emitConnection(state) {
  connectionListener(state);
}

function onGattDisconnected() {
  rxChar = null;
  clearWatches();
  emitConnection({ phase: "disconnected", text: "切断", kind: "bad", connected: false });
  log("disconnected");
}

function clearWatches() {
  if (watchedDevice) {
    watchedDevice.removeEventListener("gattserverdisconnected", onGattDisconnected);
    watchedDevice = null;
  }
  if (watchedTx) {
    watchedTx.removeEventListener("characteristicvaluechanged", onNotify);
    watchedTx = null;
  }
}

export function onNotify(event) {
  const raw = new TextDecoder().decode(event.target.value).replace(/\0/g, "").trim();
  log("RX " + raw);
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    notifyListener({ parseError: true, raw });
    return;
  }
  notifyListener(msg);
}

export async function writeCmd(text) {
  if (!rxChar) throw new Error("未接続");
  const bytes = new TextEncoder().encode(text);
  if (rxChar.properties.writeWithoutResponse) await rxChar.writeValueWithoutResponse(bytes);
  else await rxChar.writeValue(bytes);
  log("TX " + text);
}

export async function connect() {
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
  emitConnection({ phase: "selecting", text: "選択中" });
  try {
    device = await navigator.bluetooth.requestDevice({
      filters: [{ name: "SpeedGate-BLE" }, { services: [SERVICE] }],
      optionalServices: [SERVICE],
    });
    clearWatches();
    watchedDevice = device;
    device.addEventListener("gattserverdisconnected", onGattDisconnected);
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    const tx = await service.getCharacteristic(TX);
    rxChar = await service.getCharacteristic(RX);
    watchedTx = tx;
    tx.addEventListener("characteristicvaluechanged", onNotify);
    await tx.startNotifications();
    emitConnection({ phase: "connected", text: "接続中", kind: "ok", connected: true });
    log("connected " + (device.name || ""));
    await writeCmd("PING");
  } catch (err) {
    rxChar = null;
    clearWatches();
    emitConnection({
      phase: "failed",
      text: "接続失敗",
      kind: "bad",
      connected: false,
      detail: err && err.message ? err.message : String(err),
    });
    log("connect error " + (err && err.message ? err.message : String(err)));
    throw err;
  }
}

export function disconnect() {
  if (device && device.gatt && device.gatt.connected) device.gatt.disconnect();
  rxChar = null;
  clearWatches();
  emitConnection({ phase: "idle", text: "未接続", connected: false });
}
