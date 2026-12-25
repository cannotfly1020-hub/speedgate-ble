export const START_CUE_GUARD_MS = 800;

export function isStartCueGuarded(now, lastAt, guardMs = START_CUE_GUARD_MS) {
  return lastAt > 0 && now - lastAt < guardMs;
}

export function isMeasurementInProgress(mode, run) {
  if (!run || run.done || run.foul) return false;
  if (mode === "sprint") return Boolean(run.armed || run.goT != null);
  return run.startT != null;
}

export function cueStatusMessage(result, kind) {
  if (result && result.ok) {
    return kind === "goal" ? "ゴール確認音を鳴らしました。" : "スタート合図を鳴らしました。";
  }
  if (result && result.reason === "muted") return "音声はオフです。";
  return kind === "goal" ? "ゴール確認音を鳴らせませんでした。" : "スタート合図を鳴らせませんでした。";
}
