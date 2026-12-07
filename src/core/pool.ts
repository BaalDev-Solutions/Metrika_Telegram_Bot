/**
 * Runs `work` on every item, in the order of the list, with at most `size` running at once.
 * Telegram allows about 30 messages a second in all but only one a second to the same chat, so
 * a send to thousands of members is only fast when many members are served at the same time.
 * A failing item is logged and never stops the others; `stop()` returning true ends the run early.
 */
export async function pool<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>, stop: () => boolean = () => false): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) {
      const item = items[next++]!;
      try {
        await work(item);
      } catch (e) {
        console.error('pool item failed', e instanceof Error ? e.message : e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
}
