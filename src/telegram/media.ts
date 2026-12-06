/**
 * Sends each image to Telegram once. The first send uploads the bytes and stores the
 * file id Telegram returns (media_cache table); every later send of the same key reuses
 * that id: no download from Metrika, no upload, and it survives restarts.
 */
export interface MediaStore {
  getMedia(key: string): string | undefined;
  setMedia(key: string, fileId: string): void;
  deleteMedia(key: string): void;
}

/** Sends a photo given a Telegram file id or the raw bytes; returns the message id and the file id. */
export type SendPhoto = (photo: string | Buffer) => Promise<{ messageId: number; fileId?: string }>;

export class MediaCache {
  /** Bytes being loaded or just loaded (60 s), so concurrent sends share one download. */
  private recent = new Map<string, { at: number; data: Promise<Buffer | null> }>();
  /** Keys whose load failed: not retried for 5 minutes. */
  private failedUntil = new Map<string, number>();

  constructor(private readonly store: MediaStore) {}

  /**
   * Sends the image for `key`. `load` is called at most once per key (until it is uploaded).
   * Returns null when the image is not available (load returned null or failed).
   */
  async send(key: string, load: () => Promise<Buffer | null> | Buffer | null, sendPhoto: SendPhoto): Promise<number | null> {
    const cached = this.store.getMedia(key);
    if (cached) {
      try {
        return (await sendPhoto(cached)).messageId;
      } catch (e) {
        // Telegram no longer accepts this file id: forget it and upload again.
        if (!/wrong file identifier|file reference|invalid file/i.test(e instanceof Error ? e.message : String(e))) throw e;
        this.store.deleteMedia(key);
      }
    }
    const data = await this.bytes(key, load);
    if (!data) return null;
    const sent = await sendPhoto(data);
    if (sent.fileId) this.store.setMedia(key, sent.fileId);
    return sent.messageId;
  }

  private bytes(key: string, load: () => Promise<Buffer | null> | Buffer | null): Promise<Buffer | null> {
    const now = Date.now();
    if ((this.failedUntil.get(key) ?? 0) > now) return Promise.resolve(null);
    const hit = this.recent.get(key);
    if (hit && now - hit.at < 60_000) return hit.data;
    const data = Promise.resolve()
      .then(load)
      .catch((e) => {
        console.error(`image ${key} failed`, e instanceof Error ? e.message : e);
        return null;
      })
      .then((buf) => {
        if (!buf) {
          this.failedUntil.set(key, Date.now() + 45_000); // short: the next retry (every minute) fetches again
          this.recent.delete(key);
        }
        return buf;
      });
    this.recent.set(key, { at: now, data });
    for (const [k, v] of this.recent) if (now - v.at > 60_000) this.recent.delete(k);
    return data;
  }
}
