// Line diff (LCS). Runs in the browser and in node tests.
// Returns [{ op: ' ' | '-' | '+', text }].

const MAX_CELLS = 4_000_000;

export function lineDiff(a = '', b = '') {
  const A = a.split('\n');
  const B = b.split('\n');
  // Trim the common head and tail first: edits are usually small.
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const a2 = A.slice(head, A.length - tail);
  const b2 = B.slice(head, B.length - tail);
  const out = A.slice(0, head).map((text) => ({ op: ' ', text }));

  if (a2.length * b2.length > MAX_CELLS) {
    for (const text of a2) out.push({ op: '-', text });
    for (const text of b2) out.push({ op: '+', text });
  } else {
    const n = a2.length;
    const m = b2.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) { out.push({ op: ' ', text: a2[i] }); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) out.push({ op: '-', text: a2[i++] });
      else out.push({ op: '+', text: b2[j++] });
    }
    while (i < n) out.push({ op: '-', text: a2[i++] });
    while (j < m) out.push({ op: '+', text: b2[j++] });
  }
  for (const text of A.slice(A.length - tail)) out.push({ op: ' ', text });
  return out;
}

/** Counts of added and removed lines. */
export function diffStats(d) {
  let add = 0;
  let del = 0;
  for (const x of d) { if (x.op === '+') add++; else if (x.op === '-') del++; }
  return { add, del };
}
