// Time axis for a turn's track. Wall-clock time, but idle stretches (the
// agent waiting on you, a long build) are squeezed to a fixed width so the
// work stays readable. Pure: tested in node.

export const IDLE = 120_000; // gaps longer than this are squeezed
export const SQUEEZED = 20_000; // ...to this much "visual time"

/**
 * Builds a mapping from timestamps to [0, 1].
 * @param {number[]} times every start/end in the turn (subagents included)
 * @returns {{ x: (t: number) => number, breaks: number[], span: number }}
 */
export function timeAxis(times) {
  const ts = [...new Set(times.filter((t) => Number.isFinite(t)))].sort((a, b) => a - b);
  if (ts.length < 2) return { x: () => 0, breaks: [], span: 0 };
  // Cumulative visual time at each known timestamp.
  const vis = [0];
  const breaks = [];
  for (let i = 1; i < ts.length; i++) {
    const gap = ts[i] - ts[i - 1];
    const v = gap > IDLE ? SQUEEZED : gap;
    if (gap > IDLE) breaks.push(vis[i - 1] + v / 2);
    vis.push(vis[i - 1] + v);
  }
  const total = vis.at(-1) || 1;
  const x = (t) => {
    if (!Number.isFinite(t)) return 0;
    if (t <= ts[0]) return 0;
    if (t >= ts.at(-1)) return 1;
    // binary search for the segment
    let lo = 0;
    let hi = ts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= t) lo = mid; else hi = mid;
    }
    const f = (t - ts[lo]) / (ts[hi] - ts[lo] || 1);
    return (vis[lo] + f * (vis[hi] - vis[lo])) / total;
  };
  return { x, breaks: breaks.map((b) => b / total), span: total };
}

/** Every timestamp of a turn, subagent steps included. */
export function turnTimes(turn) {
  const out = [turn.start];
  for (const s of turn.steps) {
    out.push(s.start, s.end);
    for (const x of s.subagent?.steps ?? []) out.push(x.start, x.end);
  }
  return out;
}
