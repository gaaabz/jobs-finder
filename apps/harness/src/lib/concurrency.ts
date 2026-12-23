export interface MapWithConcurrencyOptions {
  /** Checked before pulling each new item; once true, remaining items are left unstarted
   *  (their slot stays undefined) while in-flight calls are allowed to finish. */
  shouldStop?: () => boolean;
}

/**
 * Maps `items` through `fn` with at most `limit` calls in flight, preserving input order in
 * the returned array regardless of completion order. `fn` should not throw for an outcome
 * the caller wants to keep going after — return a result describing the failure instead, so
 * one rejection does not abort sibling in-flight calls via Promise.all.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  options: MapWithConcurrencyOptions = {},
): Promise<(R | undefined)[]> {
  const results: (R | undefined)[] = new Array(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      if (options.shouldStop?.()) return;
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index] as T, index);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
