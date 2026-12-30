/**
 * Page side of image-check-worker.js: promise-based requests, plus a helper for controls that fire
 * faster than the worker answers (sliders, mouse moves).
 */

export function createImageCheckWorker() {
  const worker = new Worker(new URL('./image-check-worker.js', import.meta.url), { type: 'module' });
  const waiting = new Map();
  let nextId = 1;
  let broken = null;

  worker.addEventListener('message', ({ data }) => {
    const request = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error === undefined) request?.resolve(data.result);
    else request?.reject(new Error(data.error));
  });
  // Fired when the worker script cannot be loaded; without this every request would hang.
  worker.addEventListener('error', (event) => {
    broken = new Error(`Không chạy được bộ xử lý ảnh: ${event.message || 'không tải được script'}`);
    for (const { reject } of waiting.values()) reject(broken);
    waiting.clear();
  });

  return {
    request(operation, input = {}) {
      if (broken) return Promise.reject(broken);
      return new Promise((resolve, reject) => {
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ id, operation, input });
      });
    },
    dispose() { worker.terminate(); waiting.clear(); },
  };
}

/** Run `task` for the newest value only: values arriving while one runs replace each other. */
export function createLatestRunner(task) {
  let running = false;
  let queued = null;
  return async function run(value) {
    if (running) { queued = { value }; return; }
    running = true;
    try {
      await task(value);
      while (queued) {
        const next = queued;
        queued = null;
        await task(next.value);
      }
    } finally {
      running = false;
      queued = null;
    }
  };
}
