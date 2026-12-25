export function normalizeLane(raw, fallback = "A") {
  const fallbackText = fallback == null ? "" : String(fallback).trim().toUpperCase();
  const fallbackLane = fallbackText === "A" || fallbackText === "B" ? fallbackText : "A";
  if (raw == null) return fallbackLane;
  const text = String(raw).trim().toUpperCase();
  if (text === "A" || text === "B") return text;
  return fallbackLane;
}

export function createLastSeqByLane() {
  return { A: null, B: null };
}

export function resetLaneSeqState(state, lane) {
  const id = normalizeLane(lane, "A");
  state[id] = null;
  return id;
}

export function localSeqStatus(last, seq) {
  if (last != null && Number(seq) === Number(last)) return "duplicate";
  if (last != null && Number(seq) < Number(last)) return "reorder";
  if (last != null && Number(seq) > Number(last) + 1) return "gap";
  return "ok";
}

export function resolveSeqStatus(last, seq, bleStatus) {
  if (bleStatus === "duplicate" || bleStatus === "gap" || bleStatus === "reorder" || bleStatus === "ok") {
    return bleStatus;
  }
  return localSeqStatus(last, seq);
}

export function shouldDropSeq(status) {
  return status === "duplicate" || status === "reorder";
}

export function seqToast(lane, seq, status) {
  if (status === "duplicate") return `レーン ${lane} の seq ${seq} は重複のため破棄しました。`;
  if (status === "reorder") return `レーン ${lane} の seq ${seq} は順序が逆のため破棄しました。`;
  if (status === "gap") return `レーン ${lane} の seq が欠けています（${seq}）。`;
  return "";
}

export function applyLaneEvent(state, msg) {
  const lane = normalizeLane(msg && msg.lane, "A");
  if (msg && msg.ev === "boot") {
    resetLaneSeqState(state, lane);
    return { lane, status: "boot", dropped: false, toast: "" };
  }
  if (!msg || typeof msg.t !== "number" || typeof msg.seq !== "number") {
    return { lane, status: "skip", dropped: false, toast: "" };
  }
  const status = resolveSeqStatus(state[lane], msg.seq, msg.seqStatus);
  const toast = status === "ok" ? "" : seqToast(lane, msg.seq, status);
  if (shouldDropSeq(status)) return { lane, status, dropped: true, toast };
  state[lane] = msg.seq;
  return { lane, status, dropped: false, toast };
}
