// Positions for the grouped monthly bars. The rules (whole-number steps, five lines, gaps, which
// labels to skip) are the ones the chart library used, so the chart looks the same without it.
export const MARGIN = { top: 10, right: 10, bottom: 35, left: 60 };
const LINES = 4;
const GROUP_GAP = 0.24;
const BAR_GAP = 6;
const MAX_BAR = 28;
const LABEL_GAP = 5;

// The five numbers on the left axis: 0 and four equal whole-number steps that reach the largest value.
export function axisTicks(largest) {
  let step = 1;
  if (largest > 0) {
    const rough = largest / LINES;
    const unit = rough < 10 ? 1 : 5 * 10 ** (Math.floor(Math.log10(rough)) - 1);
    step = Math.ceil(rough / unit) * unit;
  }
  return [0, 1, 2, 3, 4].map((line) => line * step);
}

export function bandLayout(plotWidth, months, series) {
  const band = plotWidth / months;
  const padding = band * GROUP_GAP;
  const gap = band - 2 * padding - (series - 1) * BAR_GAP <= 0 ? 0 : BAR_GAP;
  let space = (band - 2 * padding - (series - 1) * gap) / series;
  if (space > 1) space = Math.round(space);
  const width = Math.min(space, MAX_BAR);
  return { band, width, offset: (index) => padding + (space + gap) * index + (space - width) / 2 };
}

export function barPath(x, y, width, height) {
  const r = Math.min(4, width / 2, height / 2);
  return `M${x},${y + r}A${r},${r},0,0,1,${x + r},${y}L${x + width - r},${y}A${r},${r},0,0,1,${x + width},${y + r}L${x + width},${y + height}L${x},${y + height}Z`;
}

// Where each month label goes, or null when it would touch a newer one. The newest always shows,
// moved left when it would leave the chart.
export function labelPositions(centers, widths, end) {
  const positions = centers.map(() => null);
  for (let index = centers.length - 1; index >= 0; index -= 1) {
    const half = widths[index] / 2;
    const center = index === centers.length - 1 ? Math.min(centers[index], end - half) : centers[index];
    if (center - half < 0 || center + half > end) continue;
    positions[index] = center;
    end = center - half - LABEL_GAP;
  }
  return positions;
}

// The details box sits right of and below the pointer, and flips when it would leave the chart.
export function boxPosition(point, size, start, length) {
  const after = point + 10;
  return Math.max(after + size > start + length ? point - size - 10 : after, start);
}
