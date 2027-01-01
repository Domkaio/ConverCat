/**
 * Intelligent conversion queue with concurrency control, deduplication,
 * per-item & batch cancellation, and memory-safe output cleanup.
 */

import { ConverCatError, ErrorCode, normalizeError } from './errors.js';
import { createUniqueName, fileFingerprint, uid } from './utils.js';

export const ItemStatus = Object.freeze({
  IDLE: 'idle',
  QUEUED: 'queued',
  RUNNING: 'running',
  DONE: 'done',
  ERROR: 'error',
  CANCELLED: 'cancelled',
});

export class ConversionQueue {
  /**
   * @param {{
   *   getConcurrency: () => number,
   *   processItem: (item: any, ctx: { workerIndex: number, signal: AbortSignal, setStatus: Function, setProgress: Function }) => Promise<{ blob: Blob, name: string, meta?: any }>,
   *   onBeforeRun?: () => Promise<boolean>,
   *   onCancelAll?: () => void,
   *   onItemChange?: (item: any) => void,
   *   onQueueChange?: () => void,
   * }} options
   */
  constructor(options) {
    this._options = options;
    /** @type {Array<any>} */
    this.items = [];
    this._usedNames = new Set();
    this.running = false;
    this._batchAbort = null;
  }

  /**
   * Add validated files, preventing exact duplicates already in the queue.
   * @param {Array<{ file: File, validation?: any }>} entries
   * @returns {{ added: Array<any>, skippedDuplicates: number }}
   */
  addFiles(entries) {
    const existingFingerprints = new Set(this.items.map((it) => it.fingerprint));
    const added = [];
    let skippedDuplicates = 0;

    for (const entry of entries) {
      const file = entry.file || entry;
      const fp = fileFingerprint(file);
      if (existingFingerprints.has(fp)) {
        skippedDuplicates += 1;
        continue;
      }
      existingFingerprints.add(fp);

      const item = {
        id: uid(),
        file,
        fingerprint: fp,
        validation: entry.validation || null,
        status: ItemStatus.IDLE,
        statusLabel: 'Pronto',
        progress: 0,
        error: null,
        output: null,
        abortController: null,
      };
      this.items.push(item);
      added.push(item);
    }

    if (added.length > 0) {
      this._options.onQueueChange?.();
    }

    return { added, skippedDuplicates };
  }

  /**
   * Remove a single item and release any associated output memory.
   * If the item is queued during a batch, it is cancelled cleanly.
   */
  removeItem(id) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx === -1) return false;
    const item = this.items[idx];

    if (item.status === ItemStatus.RUNNING) {
      // Cancel in-flight item instead of mutating live worker mid-flight
      this.cancelItem(id);
      return false;
    }

    this._releaseOutput(item);
    this.items.splice(idx, 1);
    this._options.onQueueChange?.();
    return true;
  }

  /**
   * Cancel a single queued or running item.
   */
  cancelItem(id) {
    const item = this.items.find((it) => it.id === id);
    if (!item) return false;

    if (item.status === ItemStatus.QUEUED) {
      item.status = ItemStatus.CANCELLED;
      item.statusLabel = 'Cancelado';
      item.progress = 0;
      this._options.onItemChange?.(item);
      return true;
    }

    if (item.status === ItemStatus.RUNNING && item.abortController) {
      item.abortController.abort();
      item.status = ItemStatus.CANCELLED;
      item.statusLabel = 'Cancelando…';
      this._options.onItemChange?.(item);
      return true;
    }

    return false;
  }

  /**
   * Cancel the entire active batch.
   */
  cancelAll() {
    if (!this.running) return;
    this._batchAbort?.abort();
    for (const item of this.items) {
      if (item.status === ItemStatus.QUEUED || item.status === ItemStatus.RUNNING) {
        item.abortController?.abort();
        item.status = ItemStatus.CANCELLED;
        item.statusLabel = 'Cancelado';
        item.progress = 0;
        this._options.onItemChange?.(item);
      }
    }
    this._options.onCancelAll?.();
  }

  /**
   * Invalidate completed/errored/cancelled items when conversion settings change.
   */
  invalidateOutputs() {
    if (this.running) return;
    this._usedNames.clear();
    for (const item of this.items) {
      if (
        item.status === ItemStatus.DONE ||
        item.status === ItemStatus.ERROR ||
        item.status === ItemStatus.CANCELLED
      ) {
        this._releaseOutput(item);
        item.status = ItemStatus.IDLE;
        item.statusLabel = 'Pronto';
        item.progress = 0;
        item.error = null;
        this._options.onItemChange?.(item);
      }
    }
    this._options.onQueueChange?.();
  }

  /**
   * Clear all items when not running, releasing all output Blobs.
   */
  clear() {
    if (this.running) return false;
    for (const item of this.items) {
      this._releaseOutput(item);
    }
    this.items.length = 0;
    this._usedNames.clear();
    this._options.onQueueChange?.();
    return true;
  }

  /**
   * Release output Blob reference for a single item (e.g. optional post-download cleanup).
   */
  _releaseOutput(item) {
    if (item.output?.previewUrl) {
      try {
        URL.revokeObjectURL(item.output.previewUrl);
      } catch {
        // Ignore
      }
    }
    item.output = null;
  }

  /**
   * Run all pending (non-done) items with bounded worker concurrency.
   * @returns {Promise<{ succeeded: number, failed: number, cancelled: number, durationMs: number }>}
   */
  async runAll() {
    if (this.running) {
      return { succeeded: 0, failed: 0, cancelled: 0, durationMs: 0 };
    }

    const pending = this.items.filter((it) => it.status !== ItemStatus.DONE);
    if (pending.length === 0) {
      return { succeeded: 0, failed: 0, cancelled: 0, durationMs: 0 };
    }

    if (this._options.onBeforeRun) {
      const ok = await this._options.onBeforeRun();
      if (!ok) return { succeeded: 0, failed: 0, cancelled: 0, durationMs: 0 };
    }

    this.running = true;
    this._batchAbort = new AbortController();
    const startTime = performance.now();

    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;

    // Seed usedNames with already-done items
    this._usedNames = new Set(
      this.items
        .filter((it) => it.status === ItemStatus.DONE && it.output?.name)
        .map((it) => it.output.name.toLowerCase())
    );

    for (const item of pending) {
      item.status = ItemStatus.QUEUED;
      item.statusLabel = 'Na fila';
      item.progress = 0;
      item.error = null;
      this._options.onItemChange?.(item);
    }

    const concurrency = Math.max(1, Math.min(pending.length, Number(this._options.getConcurrency?.()) || 1));
    let cursor = 0;

    const worker = async (workerIndex) => {
      while (cursor < pending.length) {
        if (this._batchAbort.signal.aborted) break;

        const item = pending[cursor];
        cursor += 1;

        if (!this.items.includes(item) || item.status === ItemStatus.CANCELLED) {
          cancelled += 1;
          continue;
        }

        const itemAbort = new AbortController();
        item.abortController = itemAbort;
        const onBatchAbort = () => itemAbort.abort();
        this._batchAbort.signal.addEventListener('abort', onBatchAbort, { once: true });

        item.status = ItemStatus.RUNNING;
        item.statusLabel = 'Convertendo…';
        item.progress = 0;
        this._options.onItemChange?.(item);

        const ctx = {
          workerIndex,
          signal: itemAbort.signal,
          setStatus: (label) => {
            if (item.status === ItemStatus.RUNNING) {
              item.statusLabel = label;
              this._options.onItemChange?.(item);
            }
          },
          setProgress: (value) => {
            if (item.status === ItemStatus.RUNNING) {
              const clamped = Math.max(0, Math.min(1, Number(value) || 0));
              item.progress = clamped;
              if (clamped > 0 && clamped < 1) {
                item.statusLabel = `${Math.round(clamped * 100)}%`;
              }
              this._options.onItemChange?.(item);
            }
          },
        };

        try {
          const result = await this._options.processItem(item, ctx);

          if (itemAbort.signal.aborted || this._batchAbort.signal.aborted) {
            item.status = ItemStatus.CANCELLED;
            item.statusLabel = 'Cancelado';
            item.progress = 0;
            cancelled += 1;
          } else {
            const unique = createUniqueName(result.name, this._usedNames);
            item.output = {
              blob: result.blob,
              name: unique,
              size: result.blob.size,
              meta: result.meta || null,
            };
            item.progress = 1;
            item.status = ItemStatus.DONE;
            item.statusLabel = 'Concluído';
            item.error = null;
            succeeded += 1;
          }
        } catch (err) {
          const normalized = normalizeError(err);
          if (normalized.code === ErrorCode.CANCELLED || itemAbort.signal.aborted) {
            item.status = ItemStatus.CANCELLED;
            item.statusLabel = 'Cancelado';
            item.progress = 0;
            item.error = null;
            cancelled += 1;
          } else {
            item.status = ItemStatus.ERROR;
            item.statusLabel = 'Erro';
            item.progress = 0;
            item.error = normalized instanceof ConverCatError ? normalized : normalizeError(err);
            failed += 1;
          }
        } finally {
          this._batchAbort.signal.removeEventListener('abort', onBatchAbort);
          item.abortController = null;
          this._options.onItemChange?.(item);
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, (_, w) => worker(w)));
    } finally {
      this.running = false;
      this._batchAbort = null;
      this._options.onQueueChange?.();
    }

    return {
      succeeded,
      failed,
      cancelled,
      durationMs: performance.now() - startTime,
    };
  }
}
