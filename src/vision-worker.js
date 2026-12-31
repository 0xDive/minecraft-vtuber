// Classic worker so the MediaPipe WASM loader can use importScripts.
const engine = import('./vision.js').then(({ VisionEngine }) => new VisionEngine());
self.onmessage = async ({ data: { method, args } }) => {
  const frame = method === 'detect' ? args[0] : null;
  try {
    const result = await (await engine)[method](...args);
    if (frame && args[2]) {
      result.frame = frame;
      self.postMessage({ result }, [frame]);
    } else self.postMessage({ result });
  } catch (e) {
    self.postMessage({ error: e.message || String(e) });
  } finally { frame?.close(); }
};
