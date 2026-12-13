export function workerCount(limit: number, pending: number): number {
  return Math.min(pending, Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1);
}

export function partitionBySize<T>(
  items: T[], size: (item: T) => number,
  firstCount: number, firstChars: number, count: number, chars: number,
): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < items.length;) {
    const maxCount = start === 0 ? firstCount : count;
    const maxChars = start === 0 ? firstChars : chars;
    // Always consume one item, even if it exceeds the budget.
    let end = start + 1;
    let used = size(items[start]);
    while (end < items.length && end - start < maxCount) {
      used += size(items[end]);
      if (used > maxChars) break;
      end++;
    }
    batches.push(items.slice(start, end));
    start = end;
  }
  return batches;
}
