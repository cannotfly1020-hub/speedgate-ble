export const GATE_MODE_DUAL = "dual_lane";
export const GATE_MODE_SPLIT = "split_gate";
export const SPLIT_GATE_TIMEOUT_MS = 60000;

export function normalizeGateMode(raw) {
  return raw === GATE_MODE_SPLIT ? GATE_MODE_SPLIT : GATE_MODE_DUAL;
}

export function isSplitGateActive(gateMode, measureMode) {
  return normalizeGateMode(gateMode) === GATE_MODE_SPLIT && measureMode !== "sprint";
}

export function createSplitSession() {
  return {
    phase: "idle",
    athleteId: null,
    startRecvMs: null,
    startEspT: null,
    startSeq: null,
  };
}

export function isSplitRunning(session) {
  return Boolean(session && session.phase === "running" && session.startRecvMs != null);
}

export function timeoutSplitSession(session, nowMs, timeoutMs = SPLIT_GATE_TIMEOUT_MS) {
  if (!isSplitRunning(session)) return { expired: false, session: session || createSplitSession() };
  if (Number(nowMs) - Number(session.startRecvMs) >= timeoutMs) {
    return { expired: true, session: createSplitSession() };
  }
  return { expired: false, session };
}

function laneOf(raw) {
  return String(raw || "").trim().toUpperCase() === "B" ? "B" : "A";
}

export function applySplitBeam(session, event, timeoutMs = SPLIT_GATE_TIMEOUT_MS) {
  const recvMs = Number(event && event.recvMs);
  const timed = timeoutSplitSession(session, recvMs, timeoutMs);
  const current = timed.session;
  const timedOut = timed.expired;
  const lane = laneOf(event && event.lane);

  if (lane === "B") {
    if (!isSplitRunning(current)) {
      return {
        session: current,
        action: timedOut ? "timeout-ignore-b" : "ignore-b",
        timedOut,
        toast: timedOut
          ? "区間計測がタイムアウトしたので破棄しました。スタートなしの B 通過は無視します。"
          : "スタート前の B 通過はゴールにしません。",
      };
    }
    const elapsedMs = recvMs - Number(current.startRecvMs);
    return {
      session: createSplitSession(),
      action: "finish",
      timedOut: false,
      elapsedMs,
      athleteId: current.athleteId,
      startSeq: current.startSeq,
      finishSeq: event && event.seq,
      startEspT: current.startEspT,
      finishEspT: event && event.espT,
      startRecvMs: current.startRecvMs,
      finishRecvMs: recvMs,
    };
  }

  if (isSplitRunning(current)) {
    return {
      session: current,
      action: "ignore-a",
      timedOut: false,
      toast: "計測中の A 通過は無視します。B のゴールを待っています。",
    };
  }

  if (!event || !event.athleteId) {
    return {
      session: current,
      action: "need-athlete",
      timedOut,
      toast: timedOut
        ? "区間計測がタイムアウトしたので破棄しました。順番は完了しています。"
        : "順番は完了しています。戻るか順番リセットしてください。",
    };
  }

  return {
    session: {
      phase: "running",
      athleteId: event.athleteId,
      startRecvMs: recvMs,
      startEspT: event.espT ?? null,
      startSeq: event.seq ?? null,
    },
    action: timedOut ? "timeout-start" : "start",
    timedOut,
    toast: timedOut
      ? "区間計測がタイムアウトしたので破棄し、この A 通過を新しいスタートにしました。"
      : "スタート。B の通過がゴールです。",
  };
}
