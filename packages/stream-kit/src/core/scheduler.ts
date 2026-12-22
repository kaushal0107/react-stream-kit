/**
 * Schedules a flush of buffered token updates. Returns a cancel function.
 */
export interface Scheduler {
  schedule(callback: () => void): () => void;
}

const HIDDEN_TAB_INTERVAL_MS = 100;
const FALLBACK_FRAME_MS = 16;

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * Coalesces updates into one per animation frame. Browsers pause rAF in
 * background tabs, so a hidden document falls back to a slow timer to keep
 * streams progressing. Outside the browser it degrades to a 16ms timer.
 */
export const frameScheduler: Scheduler = {
  schedule(callback) {
    if (typeof requestAnimationFrame === 'function' && !isDocumentHidden()) {
      const id = requestAnimationFrame(() => {
        callback();
      });
      return () => {
        cancelAnimationFrame(id);
      };
    }
    const delay = isDocumentHidden() ? HIDDEN_TAB_INTERVAL_MS : FALLBACK_FRAME_MS;
    const id = setTimeout(callback, delay);
    return () => {
      clearTimeout(id);
    };
  },
};

/** Flushes in a microtask: batches a synchronous burst without waiting a frame. */
export const microtaskScheduler: Scheduler = {
  schedule(callback) {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) callback();
    });
    return () => {
      cancelled = true;
    };
  },
};

/** Flushes immediately. Useful on the server or when every token must render. */
export const syncScheduler: Scheduler = {
  schedule(callback) {
    callback();
    return () => undefined;
  },
};
