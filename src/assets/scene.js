// Build the same ordered painting instructions in the browser and in SVG.
// Sequence numbers are permanent. Removing an edit never changes another target.
export function editState(strokes) {
  const restored = new Set(), deleted = new Set();
  for (const s of strokes) if (s.kind === 'restore') restored.add(s.target);
  for (const s of strokes)
    if (s.kind === 'delete' && !restored.has(s.seq)) deleted.add(s.target);
  return { restored, deleted };
}

// Each run shares the same later erasers. A later stroke goes above an earlier
// cut, and overlapping strokes keep their original (interleaved) paint order.
export function paintingRuns(strokes) {
  const { restored, deleted } = editState(strokes);
  const erasers = new Map(), runs = [];
  for (let i = strokes.length - 1; i >= 0; --i) {
    const s = strokes[i];
    if (s.kind === 'hidden' || s.kind === 'delete' || s.kind === 'restore' || restored.has(s.seq) || deleted.has(s.seq)) continue;
    const mask = erasers.get(s.author);
    if (s.erase) {
      erasers.set(s.author, { stroke: s, next: mask });
      continue;
    }
    if (!runs.length || runs.at(-1).mask !== mask) runs.push({ strokes: [], mask });
    runs.at(-1).strokes.push(s);
  }
  for (const run of runs) run.strokes.reverse();
  return runs.reverse();
}

export function appendTurn(previous, pending, author) {
  return previous.concat(pending.map((s, i) => ({ ...s, author, seq: previous.length + i + 1 })));
}

export const isEdit = s => s.erase || s.kind === 'delete' || s.kind === 'restore';
