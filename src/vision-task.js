// One in-flight frame per model. If the camera is faster, keep only a reference
// to the live video and sample it when the worker is ready. Never queue pixels.
export class VisionTask {
  constructor(kind, cpu) {
    this.kind = kind;
    this.cpu = cpu;
    this.generation = 0;
  }

  async init() {
    const { visionFiles } = await import('./vision.js');
    this.files = await visionFiles();
    if (this.closed) return;
    if (window.Worker && window.OffscreenCanvas && window.createImageBitmap) {
      try {
        this.worker = new Worker('/src/vision-worker.js');
        this.worker.onerror = e => this.pending?.reject(new Error(e.message));
        this.worker.onmessage = ({ data }) => {
          if (data.error) this.pending.reject(new Error(data.error));
          else this.pending.resolve(data.result);
        };
        this.delegate = await this.request('init', this.files, this.kind, this.cpu);
        return;
      } catch (e) {
        if (this.closed) return;
        console.warn(this.kind, 'worker unavailable, tracking locally', e);
      }
    }
    await this.local(this.cpu);
  }

  async local(cpu) {
    this.worker?.terminate();
    this.worker = null;
    const { VisionEngine } = await import('./vision.js');
    if (this.closed) return;
    this.engine = new VisionEngine();
    this.delegate = await this.engine.init(this.files, this.kind, cpu);
    if (this.closed) this.engine.model.close();
  }

  request(method, ...args) {
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.worker.postMessage({ method, args }, method === 'detect' ? [args[0]] : []);
    }).finally(() => { this.pending = null; });
  }

  discard() {
    this.waiting = false;
    this.generation++;
  }

  close() {
    this.closed = true;
    this.discard();
    this.pending?.reject(new Error('Tracker closed'));
    this.worker?.terminate();
    this.engine?.model?.close();
  }

  async submit(video, preview) {
    if (this.closed || !this.delegate) return;
    const generation = this.generation;
    let frame;
    try {
      const ts = performance.now();
      if (this.worker) {
        frame = await createImageBitmap(video);
        if (generation !== this.generation) return;
        return await this.request('detect', frame, ts, preview);
      }
      const c = this.canvas ||= document.createElement('canvas');
      if (c.width !== video.videoWidth) c.width = video.videoWidth;
      if (c.height !== video.videoHeight) c.height = video.videoHeight;
      c.getContext('2d', { alpha: false }).drawImage(video, 0, 0);
      const result = this.engine.detect(c, ts, preview);
      if (preview) result.frame = c;
      return result;
    } catch (e) {
      if (this.closed || generation !== this.generation) return;
      if (!this.worker) throw e;
      console.warn(this.kind, 'worker failed, using local CPU', e);
      await this.local(true);
    } finally {
      frame?.close();
    }
  }
}
