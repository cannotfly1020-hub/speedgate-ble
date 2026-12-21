import { validRows } from "./storage.js";

function svgEl(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

export function renderChart(svg, noteEl, rows) {
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const recent = rows.slice(0, 20).reverse();
  const valid = validRows(recent);
  if (recent.length === 0 || valid.length < 2) {
    noteEl.textContent = "グラフ表示には有効記録が2件以上必要です";
    return;
  }
  const timesPreview = valid.map((row) => Number(row.elapsedMs));
  const previewMin = Math.min(...timesPreview);
  const previewMax = Math.max(...timesPreview);
  const outlier = previewMin > 0 && previewMax / previewMin >= 2.5;
  noteEl.textContent = outlier
    ? "右が最新です。赤印はフライングです。外れ値がある場合は履歴整理を推奨します。"
    : "右が最新です。赤印はフライングです。";
  const width = 640;
  const height = 220;
  const left = 68;
  const right = 16;
  const top = 16;
  const bottom = 28;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const times = valid.map((row) => Number(row.elapsedMs));
  let min = Math.min(...times);
  let max = Math.max(...times);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const xAt = (index) => left + (recent.length === 1 ? plotW / 2 : (plotW * index) / (recent.length - 1));
  const yAt = (ms) => top + ((max - ms) / (max - min)) * plotH;
  svg.append(svgEl("text", { x: 4, y: top + 4, fill: "#a8b4a4", "font-size": "11" }));
  svg.lastChild.textContent = `${(max / 1000).toFixed(2)} s`;
  svg.append(svgEl("text", { x: 4, y: top + plotH, fill: "#a8b4a4", "font-size": "11" }));
  svg.lastChild.textContent = `${(min / 1000).toFixed(2)} s`;
  svg.append(svgEl("line", { x1: left, y1: top, x2: left, y2: top + plotH, stroke: "#314033" }));
  svg.append(svgEl("line", { x1: left, y1: top + plotH, x2: left + plotW, y2: top + plotH, stroke: "#314033" }));

  const best = Math.min(...times);
  const bestY = yAt(best);
  svg.append(svgEl("line", {
    x1: left, y1: bestY, x2: left + plotW, y2: bestY,
    stroke: "#ffc14a", "stroke-dasharray": "5 4", "stroke-width": "1.5",
  }));

  const points = [];
  recent.forEach((row, index) => {
    if (row.result === "foul" || row.elapsedMs == null) return;
    points.push(`${xAt(index)},${yAt(Number(row.elapsedMs))}`);
  });
  svg.append(svgEl("polyline", {
    points: points.join(" "),
    fill: "none",
    stroke: "#d6ff3c",
    "stroke-width": "2.5",
  }));

  recent.forEach((row, index) => {
    const x = xAt(index);
    if (row.result === "foul" || row.elapsedMs == null) {
      svg.append(svgEl("circle", { cx: x, cy: top + plotH - 2, r: 5, fill: "#ff5d45" }));
      return;
    }
    const ms = Number(row.elapsedMs);
    const bestPoint = ms === best;
    svg.append(svgEl("circle", {
      cx: x,
      cy: yAt(ms),
      r: bestPoint ? 6 : 4,
      fill: bestPoint ? "#ffc14a" : "#d6ff3c",
      stroke: bestPoint ? "#fff4cc" : "none",
      "stroke-width": bestPoint ? "2" : "0",
    }));
  });
}
