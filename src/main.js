import { tx, shortcut } from './i18n.js';
import * as THREE from 'three';
import { Stage, CAMERA_PRESETS, headTurn, anchorView, placeView } from './scene.js';
import { Avatar } from './model.js';
import { FaceTracker, PoseFilter } from './tracking.js';
import { defaultSkin, skinFromFile, storeSkin, storedSkin, clearStoredSkin } from './skin.js';
import { loadSettings, saveSettings, mergeImported, DEFAULTS } from './settings.js';
import { createCloud } from './cloud.js';
import { CloudLink } from './relay.js';
import { isDefaultRig } from './facerig.js';
import { drawPoses } from './workspace.js';
import { Signals } from './signals.js';
import { buildGui } from './ui.js';
import { Mic, MouthGate, FaceMouthGate } from './audio.js';
import { FaceEditor } from './editor.js';
import { FaceStudio } from './studio.js';
import { autoPatches, defaultSkinPatches } from './faces.js';
import { drawOverlay, drawBody } from './overlay.js';
import { BodyFilter, bodyAngles } from './body.js';
import { ArmFilter, ShoulderFilter, shoulderAngles } from './arms.js';
import { PosePlayback } from './playback.js';
import { PosePlayer, POSES } from './poses.js';
import { Background, loadBackgroundFile, saveBackgroundFile } from './background.js';
import { fetchState, fetchBackground, uploadBackground, deleteBackground, Link, lanKey, packPose } from './sync.js';
import { InvalidSkinFormat, skinFromDataURL } from './skin.js';
import { capeFromFile, capeFromHash, capeFromDataURL, storeCape, storedCape } from './cape.js';
import { CapePicker } from './capepicker.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// /overlay = the OBS Browser Source: no UI, no webcam, just the model driven by the control page.
const OVERLAY = location.pathname.startsWith('/overlay') || params.has('overlay');
// /overlay?key=… is a signed-in user's overlay on the hosted site (the key is secret, per user).
const OVERLAY_KEY = OVERLAY && /^[0-9a-f]{32}$/.test(params.get('key') || '') ? params.get('key') : null;
// Running from the local server (bun start / start.bat), which also stores shared state.
const LOCAL_SERVER = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
// A browser that had an overlay key before this visit may already have OBS set up (see connectLink).
const HAD_OVERLAY_KEY = (() => { try { return !!localStorage.getItem('mcvt.overlayKey'); } catch { return false; } })();
// Hosted overlays: how long to stay in Realtime with no control page around, then how long to sleep between checks.
const OVERLAY_IDLE = 5 * 60e3, OVERLAY_CHECK = 15e3, OVERLAY_SLEEP = 60e3;
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Resolves once the browser has drawn the page (or soon, if the tab is hidden).
const nextPaint = () => Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), sleep(150)]);
// Phones and tablets: touch-first and less GPU to spare.
const IS_PHONE = !!(navigator.userAgentData?.mobile ?? /Android|iPhone|iPod|Mobile/i.test(navigator.userAgent))
  || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820);

function readOverlayCache() {
  try { return JSON.parse(localStorage.getItem(`mcvt.overlay.${OVERLAY_KEY}`)); } catch { return null; }
}

function errorText(error) {
  if (error.name === 'NotFoundError') return tx('Device not found.');
  if (error.name === 'NotReadableError') return tx('Device is busy or unavailable.');
  if (error.name === 'SyntaxError') return tx('Invalid JSON file.');
  return tx(error.message);
}

class App {
  async init() {
    this.overlay = OVERLAY;
    if (OVERLAY) this.playback = new PosePlayback();
    // Supabase Realtime (config.js), only to connect this page to the OBS overlay on the hosted site.
    this.cloud = await createCloud();
    // The local server holds the shared state so the OBS overlay sees the same setup.
    this.serverSync = (LOCAL_SERVER || !!lanKey) && !OVERLAY_KEY;
    if (this.serverSync && !OVERLAY) {
      this.lanUrls = await fetch('/api/lan').then((r) => r.json()).catch(() => []);
    }
    // After an import/reset the local copy is newer, so it wins once.
    const preferLocal = sessionStorage.getItem('mcvt.preferLocal') === '1';
    sessionStorage.removeItem('mcvt.preferLocal');
    const server = preferLocal || !this.serverSync ? null : await fetchState();
    // A keyed overlay shows the last avatar it was sent until the control page connects.
    const remote = server || (OVERLAY_KEY ? readOverlayCache() : null);
    const firstVisit = !OVERLAY && !remote && localStorage.getItem('mcvt.settings.v1') === null;
    this.settings = remote?.settings ? mergeImported(remote.settings) : (OVERLAY ? DEFAULTS() : loadSettings());
    if (server?.settings && !OVERLAY) saveSettings(this.settings);
    if (firstVisit && IS_PHONE) {
      // Phones: start light. Everything can be turned back up under Performance and Arm tracking.
      const s = this.settings;
      s.arms.quality = 'lite'; s.arms.handAssist = false;
      Object.assign(s.perf, { bodyEvery: 3, renderScale: 0.75, shadowSize: 1024 });
      s.lighting.shadows = false;
      s.tracking.previewSize = 'small';
      saveSettings(s);
      this.phoneDefaults = true;
    }

    this.stage = new Stage($('stage'));
    this.avatar = new Avatar();
    this.stage.scene.add(this.avatar.root);
    this.stage.scene.add(this.avatar.nametag.group);
    this.tracker = new FaceTracker($('video'));
    this.tracker.onError = (err) => {
      this.stopCamera();
      this.trackerReady = null;
      this.status(tx('Tracking failed: {0}', errorText(err)), 'err');
    };
    this.tracker.onHandError = (err) => {
      console.warn('Wrist assist unavailable', err);
      this.toast(tx('Wrist assist unavailable. Standard arm tracking is still active.'), true);
    };
    this.tracker.onBodyError = (err) => this.toast(tx('Body tracking stopped: {0}', errorText(err)), true);
    this.tracker.onEnded = () => this.reconnectCamera();
    this.filter = new PoseFilter();
    this.armFilter = new ArmFilter();
    this.shoulders = new ShoulderFilter();
    this.bodyFilter = new BodyFilter();
    this.poses = new PosePlayer();
    this.mic = new Mic();
    this.gate = new MouthGate();
    this.faceGate = new FaceMouthGate();
    this.overlays = 0;

    // Background: server copy first; otherwise the browser's own copy (and share it).
    this.bg = new Background($('bg'));
    // Backgrounds stay in this browser (and the local server).
    // Overlays fetch on WebSocket open, including reconnects. Avoid downloading large videos twice.
    const serverBg = OVERLAY || preferLocal || !this.serverSync ? null : await fetchBackground();
    if (serverBg) await this.bg.setFile(serverBg, !OVERLAY).catch(() => {});
    else if (!OVERLAY) {
      const local = await loadBackgroundFile();
      if (local) {
        await this.bg.setFile(local, false).catch(() => {});
        if (this.serverSync) uploadBackground(local).catch(() => {});
      }
    }
    // Skin: same idea.
    if (remote?.skin && DATA_IMAGE.test(remote.skin)) {
      try { this.skin = await skinFromDataURL(remote.skin); if (!OVERLAY) storeSkin(remote.skin); } catch { this.skin = null; }
    }
    this.skin ||= (OVERLAY ? null : await storedSkin()) || await defaultSkin();
    if (!OVERLAY) this.defaultSkinURL = (await defaultSkin()).dataURL;   // to recognise it when saved elsewhere
    // Cape: same idea (null = no cape).
    if (remote && 'cape' in remote) {
      this.cape = remote.cape && DATA_IMAGE.test(remote.cape) ? await capeFromDataURL(remote.cape).catch(() => null) : null;
      if (!OVERLAY) storeCape(this.cape?.dataURL ?? null);
    } else this.cape = OVERLAY ? null : await storedCape();
    if (!this.settings.face.patches) this.regenerateFaces(true);
    if (!OVERLAY) this.fitDefaultFace();   // the overlay can't tell the default skin: it shows what it's sent
    if (firstVisit) this.newInstallDefaults();
    if (!OVERLAY) { this.editor = new FaceEditor(this); this.studio = new FaceStudio(this); this.capePicker = new CapePicker(this); }
    this.rebuildModel();
    this.built = true;
    this.applyLighting();
    this.applyScene();
    this.stage.setCamera(this.settings.scene.camera || CAMERA_PRESETS.upper);

    this.connectLink();
    this.last = this.lastRender = this.lastPoseSent = this.lastAnimFrame = performance.now();
    this.renderCount = 0; this.renderFps = 0; this.fpsT = this.last;
    this.applyPerf();
    this.stage.renderer.setAnimationLoop(() => this.frame());
    if (OVERLAY) {   // the overlay only draws what the control page sends
      // OBS keeps browser sources running, overnight too. With no control page around, leave
      // Realtime (it caps open connections) and look in again every minute.
      setInterval(() => {
        if (!(this.link instanceof CloudLink) || !this.controlAway) return;
        if (performance.now() - this.controlAway < (this.dozing ? OVERLAY_CHECK : OVERLAY_IDLE)) return;
        this.dozing = true;
        this.link.close();
        this.link = null;
        this._linkT = setTimeout(() => this.connectLink(), OVERLAY_SLEEP);
      }, 5000);
      return;
    }

    import('/config.js').then((c) => { if (c.default?.version) $('version').textContent = `v${c.default.version}`; }).catch(() => {});
    this.stage.controls.addEventListener('start', () => {   // dragging the camera takes it back from follow mode
      if (this.settings.scene.follow) { this.settings.scene.follow = false; this.followCtrl?.updateDisplay(); }
    });
    this.stage.controls.addEventListener('end', () => { this.settings.scene.camera = this.stage.getCamera(); this.save(); });
    this.stage.controls.addEventListener('change', () => {
      if (this.settings.scene.follow) return;   // overlays follow the head themselves
      const now = performance.now();
      if (this.overlays && now - (this._camSent || 0) > 40) { this._camSent = now; this.link?.send({ type: 'camera', camera: this.stage.getCamera() }); }
    });
    this.signals = new Signals();
    this.gui = buildGui(this);
    this.setupInput();
    this.setupBackgroundTicks();
    this.status(tx('Camera off'), 'warn');
    if (this.phoneDefaults) this.toast(tx('Phone detected: using lighter settings (Lite arm tracking). Change them under Performance'));
    if (preferLocal) this.pushState();

    // Load the tracking model in the background so the page appears immediately.
    // Turn the webcam/mic back on if they were on last time.
    if (this.settings.tracking.autoStart || new URLSearchParams(location.search).has('autostart')) this.startCamera();
    if (this.settings.audio.autoStart) this.startMic();
  }

  // ---------------------------------------------------------------- OBS link
  /**
   * The live link to OBS: the user's own Realtime channel + direct WebRTC when signed in
   * (relay.js), the local server's WebSocket when running locally (sync.js), or none.
   */
  connectLink() {
    clearTimeout(this._linkT);
    this.link?.close();
    this.link = null;
    this.overlays = 0;
    // Hosted: the control page only joins Realtime once this browser has used OBS (it caps open connections).
    const key = this.overlay ? OVERLAY_KEY : (this.hostedObs && (this.obsUsed || HAD_OVERLAY_KEY) ? this.overlayKey : null);
    const role = this.overlay ? 'overlay' : 'control';
    if (key && this.cloud) {
      this.link = new CloudLink(this.cloud.client, key, role, (m) => this.onLink(m));
      if (this.overlay) this.controlAway = performance.now();
      // shortcut: browsers from before the obsUsed flag look for an OBS overlay for 90 s (longer than a sleeping overlay's minute); drop this once they've had time to visit.
      else if (!this.obsUsed) this._linkT = setTimeout(() => { if (!this.obsUsed) { this.link?.close(); this.link = null; this.obsStatus?.(); } }, 90e3);
    } else if (this.serverSync) this.link = new Link(role, (m) => this.onLink(m));
    else if (this.overlay) console.warn(OVERLAY_KEY ? 'The OBS link is not set up on this site' : 'This overlay link has no key: copy it again from the control page');
    if (!this.overlay) { this.obsStatus?.(); this.pushState(true); }
  }

  onLink(m) {
    const local = this.link instanceof Link;
    if (!this.overlay) {
      if (m.type === 'open') this.pushState(true);              // (re)connected: make sure the other side is current
      if (m.type === 'overlays') {
        if (m.count > this.overlays) this.pushState(true);
        if (m.count) this.obsUsed = true;
        this.overlays = m.count;
      }
      if (m.type === 'closed' && local) this.overlays = 0;      // (a direct WebRTC link survives a channel hiccup)
      this.obsStatus?.();
      return;
    }
    switch (m.type) {
      case 'open':
        // Catch up on anything that changed while disconnected.
        if (local) this.queue(async () => { const st = await fetchState(); if (st) await this.applyRemoteState(st); await this.refreshRemoteBackground(); });
        break;
      case 'state': this.queue(async () => { await this.applyRemoteState(m.state); this.cacheOverlayState(m.state); }); break;
      case 'background': if (local) this.queue(() => this.refreshRemoteBackground()); break;
      case 'camera': if (m.camera) this.stage.setCamera(m.camera); break;
      case 'pose': this.playback.push(m, performance.now()); break;
      case 'controls':
        this.controlAway = m.count ? 0 : this.controlAway || performance.now();
        if (m.count) this.dozing = false;
        break;
    }
  }

  /** A keyed overlay remembers the last avatar, so OBS shows it straight away next time. */
  cacheOverlayState(state) {
    if (!OVERLAY_KEY) return;
    clearTimeout(this._cacheT);
    this._cacheT = setTimeout(() => {
      try { localStorage.setItem(`mcvt.overlay.${OVERLAY_KEY}`, JSON.stringify(state)); } catch { /* full: fine */ }
    }, 1000);
  }
  queue(fn) { this._q = (this._q || Promise.resolve()).then(fn).catch((e) => console.warn(e)); }

  async applyRemoteState(state) {
    if (!state?.settings) return;
    const next = mergeImported(state.settings);
    let skinChanged = false, capeChanged = false;
    if (state.skin && DATA_IMAGE.test(state.skin) && state.skin !== this.skin?.dataURL) {
      this.skin = await skinFromDataURL(state.skin);
      skinChanged = true;
    }
    if ('cape' in state && (state.cape || null) !== (this.cape?.dataURL ?? null)) {
      this.cape = state.cape && DATA_IMAGE.test(state.cape) ? await capeFromDataURL(state.cape).catch(() => null) : null;
      capeChanged = true;
    }
    const key = (s) => JSON.stringify([s.model, s.face, s.skin.arms, s.body.legs]);
    const rebuild = skinChanged || key(next) !== key(this.settings);
    const camChanged = JSON.stringify(next.scene.camera) !== JSON.stringify(this.settings.scene.camera);
    this.settings = next;
    if (rebuild) this.rebuildModel(); else { this.avatar.settings = next; if (capeChanged) this.avatar.setCape(this.cape); }
    this.applyLighting(); this.applyScene(); this.applyPerf();
    if (camChanged && next.scene.camera) this.stage.setCamera(next.scene.camera);
  }

  async refreshRemoteBackground() {
    const blob = await fetchBackground();
    if (blob) await this.bg.setFile(blob, false); else await this.bg.clearFile();
    this.applyScene();
  }

  /** Send settings + skin to OBS overlays (and the local server, which saves them). */
  pushState(now = false) {
    if (this.overlay || !this.link) return;
    clearTimeout(this._pushT);
    const go = () => this.link?.send({ type: 'state', state: { settings: this.settings, skin: this.skin.dataURL, cape: this.cape?.dataURL ?? null } });
    if (now) go(); else this._pushT = setTimeout(go, 250);
  }

  /** Hosted site: OBS connects through Supabase Realtime, using this browser's own secret key. */
  get hostedObs() { return !!this.cloud && !this.serverSync; }
  /** This browser has copied an overlay URL or had an overlay connect: keep the hosted link open. */
  get obsUsed() { try { return localStorage.getItem('mcvt.obsUsed') === '1'; } catch { return false; } }
  set obsUsed(v) { try { localStorage.setItem('mcvt.obsUsed', v ? '1' : '0'); } catch { /* storage blocked */ } }
  /** This browser's secret OBS overlay key: made once and kept in this browser. */
  get overlayKey() {
    let k = null;
    try { k = localStorage.getItem('mcvt.overlayKey'); } catch { /* storage blocked */ }
    if (!/^[0-9a-f]{32}$/.test(k || '')) {
      k = crypto.randomUUID().replaceAll('-', '');
      try { localStorage.setItem('mcvt.overlayKey', k); } catch { /* storage blocked */ }
    }
    return k;
  }
  /** The OBS overlay URL, and copying it. Hosted site: a secret link for this browser. */
  get overlayUrl() {
    // Hosted: no key until the URL is first copied, so later visits don't look for an overlay that can't exist.
    if (this.hostedObs) return this.obsUsed || HAD_OVERLAY_KEY ? `${location.origin}/overlay?key=${this.overlayKey}` : '';
    return this.serverSync ? `${location.origin}/overlay` : '';
  }
  /** A new secret link (if the old one leaked). The old link stops working. */
  newOverlayLink() {
    if (!confirm(tx('Make a new OBS overlay link? The old link stops working, so you\'ll need to paste the new one into OBS.'))) return;
    try { localStorage.removeItem('mcvt.overlayKey'); } catch { /* storage blocked */ }
    this.connectLink();
    this.obsStatus?.();
    this.copyOverlayUrl();
  }
  async copyOverlayUrl(url = this.overlayUrl) {
    if (this.hostedObs && !this.obsUsed) {
      this.obsUsed = true;
      if (!this.link) this.connectLink();
      url = this.overlayUrl;
    }
    if (!url) return this.toast(tx('The OBS overlay isn\'t available on this site. Run the app with the local server (bun start)'), true);
    try { await navigator.clipboard.writeText(url); this.toast(tx('Copied. In OBS add a Browser source and paste it. Keep this link private')); }
    catch { prompt(tx('Copy this URL into an OBS Browser source:'), url); }
  }

  /**
   * Browsers stop or slow animation frames when the window is minimised or covered (e.g. by OBS).
   * A worker timer keeps tracking and sending poses to OBS whenever animation frames stall.
   * (Not document.hidden: Electron keeps that false when the window is minimised, since backgroundThrottling is off.)
   */
  setupBackgroundTicks() {
    const src = 'setInterval(()=>postMessage(0),1000/30);';
    this.ticker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    this.ticker.onmessage = () => { if (performance.now() - this.lastAnimFrame > 100) this.frame(true); };
  }

  frame(background = false) {
    const now = performance.now();
    if (this.overlay) return this.overlayFrame(now);
    if (!background) this.lastAnimFrame = now;
    const hidden = document.hidden || background;
    // Tracking runs every display frame, so no webcam frames are missed even when rendering is capped.
    const tr = this.settings.tracking;
    const preview = tr.showPreview && (!document.body.classList.contains('hide-ui') || tr.previewOnStream);
    this.tracker.visibility = this.settings.arms.minVisibility;
    const fresh = this.tracker.running && this.tracker.poll(hidden, preview);
    // First start: keep "please wait" up until a webcam frame has actually been tracked.
    if (this.busyWait && (this.tracker.seq > this.busyWait.seq || now > this.busyWait.until || !this.tracker.running)) {
      this.camWarm = this.tracker.seq > this.busyWait.seq;
      this.busyWait = null;
      this.hideBusy();
    }
    const draw = !hidden && !this.overCap(now);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    let pose = this.filter.update(this.tracker.running ? this.tracker.raw : null, this.settings, dt, now, this.tracker.seq);
    const { poseImage, poseWorld, bodySeq, bodyTime } = this.tracker;
    this.shoulders.apply(pose, poseImage, poseWorld, this.settings, dt, bodySeq);
    this.bodyFilter.apply(pose, poseImage, poseWorld, this.settings, dt, bodySeq);
    pose.arms = this.armFilter.update(this.tracker.running ? poseImage : null, poseWorld, this.settings, dt, bodySeq, now, bodyTime);
    if (this.tracker.running) {
      if (!hidden && !this.camStarting && !document.body.classList.contains('hide-ui')) {
        this.signals.update(this.tracker, pose.arms, this.settings.arms, now, this.settings.body.legs ? this.bodyFilter.legsSeen : null);
      }
      if (fresh && preview && !hidden && this.tracker.frame) this.drawPreview(pose);
    }
    this.updateMouth(pose, now, dt);
    pose = this.autoBlink(pose, now);
    pose = this.poses.apply(pose, this.settings, dt, now / 1000);
    if (this.settings.audio.mouthOff) pose = { ...pose, mouthLevel: 0, talk: 0 };   // poses can open it too
    const forced = this.editor.previewState();
    if (forced) pose = { ...pose, blinkR: forced.eyeR, blinkL: forced.eyeL, mouthLevel: forced.mouth, talk: 0 };
    pose = this.studio.apply(pose);   // the Face designer's test sliders, while it's open
    // Stream the pose to OBS overlays (at most ~60 times a second).
    const interval = 1000 / 60;
    const elapsed = now - this.lastPoseSent;
    if (this.overlays && elapsed >= interval - 0.5) {
      this.lastPoseSent = elapsed > 2 * interval ? now : this.lastPoseSent + interval;
      this.link?.send(packPose(pose, now));
    }
    if (!draw) return;   // A local render cap must not throttle OBS or motion filters.
    this.pose = pose;
    this.avatar.update(pose, this.settings);
    this.followCamera(pose);
    this.avatar.updateNametag(this.stage.camera, this.settings);
    this.stage.render();
    this.studio.draw();
    this.countFps(now);
  }

  /** True when drawing now would exceed Max render FPS (the overlay gets it from the control page's settings). */
  overCap(now) {
    const cap = this.settings.perf.fpsCap;
    if (!cap) return false;
    const interval = 1000 / cap, elapsed = now - this.lastRender;
    if (elapsed < interval - 0.5) return true;
    // Step by exactly one interval so the average hits the cap on any refresh rate
    // (now - elapsed % interval overshot: a frame just under one interval didn't advance the clock).
    this.lastRender = elapsed > interval * 2 ? now : this.lastRender + interval;
    return false;
  }

  /** OBS overlay: sample the control page motion at the overlay refresh rate. */
  overlayFrame(now) {
    if (this.overCap(now)) return;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const delay = lanKey ? this.settings.obs.bufferMs : this.serverSync ? 0 : undefined;
    const p = this.playback.update(now, dt, delay);
    this.avatar.update(p, this.settings);
    this.followCamera(p);
    this.avatar.updateNametag(this.stage.camera, this.settings);
    this.stage.render();
  }

  countFps(now) {
    this.renderCount++;
    if (now - this.fpsT < 500) return;
    this.renderFps = (this.renderCount * 1000) / (now - this.fpsT);
    this.renderCount = 0; this.fpsT = now;
    $('frame-rate').setAttribute('aria-pressed', this.settings.perf.showFps);
    $('frame-rate').querySelector('span').textContent = Math.round(this.renderFps) + ' FPS';
    const el = $('fps');
    if (!this.settings.perf.showFps) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    const t = this.tracker, cam = t.cameraInfo;
    const parts = [`${tx('Render')} <b>${this.renderFps.toFixed(0)}</b> fps`];
    if (t.running) {
      parts.push(`${tx('Tracking')} <b>${t.fps.toFixed(0)}</b> fps`);
      if (cam) parts.push(`${tx('Webcam')} ${cam.width}×${cam.height} @ ${Math.round(cam.fps)}`);
      parts.push(`${tx('Face')} ${t.faceDelegate} ${t.faceMs.toFixed(1)} ${tx('ms')}` + (t.poseDelegate ? ` · ${tx('Body')} ${t.poseDelegate} ${t.poseMs.toFixed(1)} ${tx('ms')} · ${t.bodyFps.toFixed(0)} fps` : ''));
      if (t.handTask?.delegate) parts.push(`${tx('Hands')} ${t.handTask.delegate} ${t.handMs.toFixed(1)} ${tx('ms')}`);
    }
    el.innerHTML = parts.join('<span class="sep">|</span>');
  }

  /** Apply the Performance settings that don't need a restart. */
  applyPerf() {
    const p = this.settings.perf;
    this.stage.setRenderScale(p.renderScale);
    this.tracker.bodyEvery = Math.max(1, p.bodyEvery | 0);
    if (!p.showFps) $('fps').style.display = 'none';
  }

  /** One click: the cheap options for slower PCs. */
  fastPreset() {
    const s = this.settings;
    Object.assign(s.perf, { bodyEvery: 3, renderScale: 0.75, shadowSize: 1024, showFps: true });
    s.arms.quality = 'lite'; s.arms.handAssist = false;
    s.lighting.shadows = false;
    s.tracking.overlay = s.tracking.overlay === 'mesh' ? 'contours' : s.tracking.overlay;
    this.applyPerf(); this.applyLighting(); this.applyBodyTracking(); this.save();
    for (const c of this.gui.controllersRecursive()) c.updateDisplay();
    this.toast(tx('Fast preset applied: Lite body tracker, body every 3rd frame, 75% resolution, no shadows'));
  }

  // ---------------------------------------------------------------- model / scene
  rebuildModel() {
    this.avatar.cape = this.cape;
    this.avatar.build(this.skin, this.settings);
    this.editor?.refresh();
  }
  /** Re-guess the expression faces from the skin (unless the user has painted their own). */
  /** Is this the default skin (also when it was saved in the browser)? */
  isDefaultSkin(skin) { return !!skin && (skin.isDefault || (!!this.defaultSkinURL && skin.dataURL === this.defaultSkinURL)); }
  /** New installs (and Reset everything) start with these on; settings saved by older versions keep them off. */
  newInstallDefaults() {
    const rig = this.settings.face.rig;
    rig.useEyes = rig.useMouth = this.isDefaultSkin(this.skin);   // the default design is made for the default skin
    this.settings.model.hair = true;
  }
  /** The default skin's Default face (its eyes and mouth painted out) belongs to that skin, unless it was edited. */
  fitDefaultFace() {
    const P = this.settings.face.patches, def = defaultSkinPatches().designed;
    if (this.isDefaultSkin(this.skin)) P.designed ||= def;
    else if (JSON.stringify(P.designed) === JSON.stringify(def)) delete P.designed;
  }
  regenerateFaces(force = false) {
    const f = this.settings.face;
    if (!force && !f.autoGenerated) return false;
    // The default skin has hand-painted faces; any other skin gets faces guessed from it.
    f.patches = this.isDefaultSkin(this.skin) ? defaultSkinPatches() : autoPatches(this.skin, this.settings.model.showOuter);
    f.autoGenerated = true;
    this.avatar.invalidateFaces();   // head is rebuilt on the next frame
    this.save();
    return true;
  }
  applyLighting() { this.stage.applyLighting(this.settings); }
  applyScene() {
    // In OBS the background is usually transparent so the model sits on top of your scene.
    const s = this.settings;
    // ?green: the output window, captured as a window, where green + Chroma Key is reliable and transparency isn't.
    const eff = this.overlay && s.obs.transparent ? { ...s, scene: { ...s.scene, background: params.has('green') ? 'green' : 'transparent' } } : s;
    this.stage.applyScene(eff);
    $('viewport').classList.toggle('studio-backdrop', !this.overlay && eff.scene.background === 'color' && eff.scene.bgColor === '#1d2230');
    this.bg?.apply(eff.scene);
    if (this.overlay) { this.stage.controls.enabled = false; return; }
    const tr = this.settings.tracking, pv = $('preview');
    pv.style.display = this.tracker?.running && tr.showPreview ? 'block' : 'none';
    pv.classList.toggle('mirror', tr.mirror);
    pv.classList.toggle('keep', tr.previewOnStream);
    pv.dataset.size = tr.previewSize;
    if (this.tracker && !tr.showPreview) $('overlay').getContext('2d').clearRect(0, 0, 1e4, 1e4);
  }
  setView(name) {
    this.stage.setCamera(CAMERA_PRESETS[name]);
    this.syncView?.();
    if (this.settings.scene.follow) this.anchorFollow({});   // presets are framed for a head facing forward
    this.settings.scene.camera = this.stage.getCamera();
    this.save();
  }
  /** The head pivot in the world, and the turn of the face (yaw and pitch, no roll or talking nod). */
  headFrame(pose) {
    const head = this.avatar.groups.head;
    head.updateWorldMatrix(true, false);
    return { pivot: head.getWorldPosition(new THREE.Vector3()), q: headTurn(pose) };
  }
  /** Camera follow: remember where the camera is relative to the head now, as if facing forward. */
  anchorFollow(pose = this.pose || {}) {
    const { pivot, q } = this.headFrame(pose);
    this.settings.scene.followView = anchorView(this.stage.camera.position, this.stage.controls.target, pivot, q);
  }
  /** Camera follow: keep the camera's place relative to the head, so it turns as you turn. */
  followCamera(pose) {
    const sc = this.settings.scene, v = sc.followView;
    if (!sc.follow || !v) return;
    const { pivot, q } = this.headFrame(pose);
    placeView(v, pivot, q, this.stage.camera.position, this.stage.controls.target);
  }
  save() {
    if (this.overlay) return;
    saveSettings(this.settings);
    this.pushState();
    $('preview').classList.toggle('mirror', this.settings.tracking.mirror);
  }

  // ---------------------------------------------------------------- skins
  setSkin(skin, label) {
    this.skin = skin;
    drawPoses(skin);
    // The default design only fits the default skin: loading another one turns it off, unless the design was edited.
    const rig = this.settings.face.rig;
    if (!this.isDefaultSkin(skin) && isDefaultRig(rig)) { rig.useEyes = rig.useMouth = false; this.rigCtrls?.forEach((c) => c.updateDisplay()); }
    storeSkin(skin.dataURL);
    const regenerated = this.regenerateFaces();
    this.fitDefaultFace();
    this.rebuildModel();
    this.save();
    this.toast(`${tx('{0} loaded', label)}${skin.slim ? tx(' (slim arms detected)') : ''}${regenerated ? '' : tx('. Your painted faces were kept')}`);
    this.blinkTip();
  }
  /** After a skin change, a corner tip: the blink face is guessed from the skin and may not fit it. */
  blinkTip() {
    $('blink-tip').classList.add('show');
    clearTimeout(this._tipT);
    this._tipT = setTimeout(() => $('blink-tip').classList.remove('show'), 10000);
  }
  pickSkinFile() { $('file-skin').click(); }

  // ---------------------------------------------------------------- capes
  /** cape: prepareCape() result or null. id: 'none' | 'custom' | official texture hash. */
  setCape(cape, id, name) {
    this.cape = cape;
    Object.assign(this.settings.cape, { id: cape ? id : 'none', name: cape ? name : '', show: cape ? true : this.settings.cape.show });
    storeCape(cape?.dataURL ?? null);
    this.avatar.setCape(cape);
    this.save(); this.refreshGui();
    this.capePicker?.refresh();
    this.toast(cape ? tx('Cape: {0}', name) : tx('Cape removed'));
  }
  removeCape() { this.setCape(null); }
  pickCapeFile() { $('file-cape').click(); }
  async loadCapeFile(file) {
    try { this.setCape(await capeFromFile(file), 'custom', file.name.replace(/\.png$/i, '')); } catch (e) { this.toast(errorText(e), true); }
  }
  async useOfficialCape(entry) {
    try { this.setCape(await capeFromHash(entry.hash), entry.hash, entry.name); }
    catch { this.toast(tx('Couldn\'t download the {0} cape. Is this PC online?', entry.name), true); }
  }

  // ---------------------------------------------------------------- background image
  pickBackgroundFile() { $('file-bg').click(); }
  async setBackgroundFile(file) {
    try {
      await this.bg.setFile(file);
      if (this.serverSync) uploadBackground(file).catch((e) => this.toast(tx('OBS won\'t get this background: {0}', errorText(e)), true));
      this.settings.scene.background = 'image';
      this.applyScene(); this.save(); this.refreshGui();
      this.toast(this.hostedObs
        ? tx('Background set to {0}. It\'s kept in this browser only, not in OBS: add your background in OBS behind the overlay', file.name || tx('image'))
        : tx('Background set to {0}', file.name || tx('image')));
    } catch (e) { this.toast(tx('Could not use that background: {0}', errorText(e)), true); }
  }
  async removeBackground() {
    await this.bg.clearFile();
    if (this.serverSync) await deleteBackground();
    this.settings.scene.bgUrl = '';
    this.settings.scene.background = 'color';
    this.applyScene(); this.save(); this.refreshGui();
    this.toast(tx('Background image removed'));
  }
  refreshGui() { for (const c of this.gui?.controllersRecursive() ?? []) c.updateDisplay(); }

  /** Dropped/picked image: a skin if it has skin dimensions, otherwise a background. */
  async loadImageFile(file) {
    if (file.name.endsWith('.json')) return this.applyImported(file);
    if (file.type.startsWith('video/')) return this.setBackgroundFile(file);
    try { this.setSkin(await skinFromFile(file), file.name); }
    catch (e) {
      if (e instanceof InvalidSkinFormat) {
        // Cape-only formats (46×22, 22×17) aren't skins; 64×32 capes need the cape button.
        if (file.type === 'image/png') try { return this.setCape(await capeFromFile(file), 'custom', file.name.replace(/\.png$/i, '')); } catch {}
        return this.setBackgroundFile(file);
      }
      this.toast(errorText(e), true);
    }
  }
  async loadSkinFile(file) {
    try { this.setSkin(await skinFromFile(file), file.name); } catch (e) { this.toast(errorText(e), true); }
  }
  async resetSkin() { clearStoredSkin(); this.skin = await defaultSkin(); drawPoses(this.skin); this.regenerateFaces(); this.fitDefaultFace(); this.rebuildModel(); this.save(); this.toast(tx('Using the default skin')); this.blinkTip(); }

  // ---------------------------------------------------------------- webcam
  async toggleCamera() { if (this.tracker.running) this.stopCamera(); else this.startCamera(); }
  async startCamera() {
    if (this.camStarting) return false;
    this.camStarting = true;
    const first = !this.camWarm;
    this.setCamButton();
    try {
      this.status(tx('Starting webcam…'), 'warn');
      if (first) {
        // The first start loads and warms up face tracking, which can freeze a phone for a few
        // seconds. Say so before it happens, and let the browser draw the message first.
        this.showBusy(tx('Starting your webcam…'), tx('Setting up face tracking. This takes a few seconds the first time, and the page may pause for a moment. Your camera stays on your device.'));
        await nextPaint();
      }
      await this.loadTracker();
      // Reapply on every camera start so failed arm/hand workers can recover.
      await this.applyBodyTracking();
      const p = this.settings.perf;
      await this.tracker.start(this.settings.tracking.deviceId, { fps: p.cameraFps, res: p.cameraRes });
      const cam = this.tracker.cameraInfo;
      if (cam && p.cameraFps > 30 && cam.fps && cam.fps < p.cameraFps - 1) {
        this.toast(tx('Your webcam is running at {0} fps. It doesn\'t offer {1} fps at this resolution', Math.round(cam.fps), p.cameraFps));
      }
      if (first) this.busyWait = { seq: this.tracker.seq, until: performance.now() + 20000 };
      this.settings.tracking.autoStart = true; this.save();
      this.applyScene();
      const cams = await FaceTracker.cameras();
      const opts = { [tx('Default camera')]: '' };
      cams.forEach((c, i) => { opts[c.label || tx('Camera {0}', i + 1)] = c.deviceId; });
      this.camOptions = opts;
      this.deviceCtrl.options(opts);
      return true;
    } catch (e) {
      console.error(e);
      const msg = e.name === 'NotAllowedError' ? tx('Webcam permission was denied. Allow camera access in the address bar.') : tx('Webcam error: {0}', errorText(e));
      this.status(msg, 'err');
      this.busyWait = null;
      this.hideBusy();
      return false;
    } finally {
      this.camStarting = false;
      this.setCamButton();
    }
  }
  setCamButton() {
    const b = $('btn-cam');
    if (!b) return;
    b.disabled = !!this.camStarting;
    b.querySelector('span').textContent = this.camStarting ? tx('Starting…') : this.tracker.running ? tx('Stop webcam') : tx('Start webcam');
    b.setAttribute('aria-label', b.querySelector('span').textContent);
    const active = this.tracker.running && !this.camStarting;
    b.classList.toggle('on', active);
    $('btn-cal').disabled = !active;
    $('signals').hidden = !active;
    document.body.classList.toggle('cam-on', active);
    if (!active) this.signals.reset();
  }
  showBusy(title, text) {
    $('busy-title').textContent = title;
    $('busy-text').textContent = text;
    $('busy').classList.add('show');
  }
  hideBusy() { $('busy').classList.remove('show'); }
  /** The camera was switched off from outside (Windows, another app): keep trying to get it back. */
  async reconnectCamera() {
    if (this.reconnecting) return;
    this.reconnecting = true;
    this.tracker.stop();
    this.status(tx('connecting…'), 'warn');
    this.applyScene();
    this.setCamButton();
    this.toast(tx('The webcam was switched off by Windows or another app. Reconnecting…'), true);
    while (this.settings.tracking.autoStart && !this.tracker.running) {
      await new Promise((r) => setTimeout(r, 2000));
      if (!this.settings.tracking.autoStart || this.tracker.running) break;   // stopped or restarted by hand
      if (await this.startCamera()) { this.toast(tx('Webcam reconnected')); break; }
    }
    this.reconnecting = false;
  }
  stopCamera() {
    this.tracker.stop();
    this.filter.reset();
    this.armFilter.reset();
    this.settings.tracking.autoStart = false; this.save();
    this.setCamButton();
    this.applyScene();
    this.status(tx('Webcam stopped'), 'warn');
  }
  // ---------------------------------------------------------------- microphone
  toggleMic() { if (this.mic.running) this.stopMic(); else this.startMic(); }
  async startMic() {
    if (this.micStarting) return;
    this.micStarting = true;
    $('start-mic').disabled = true;
    this.micButton.disable();
    try {
      const a = this.settings.audio;
      await this.mic.start(a.deviceId, a.noiseSuppression);
      a.autoStart = true; this.save();
      this.applyScene();
      const mics = await Mic.devices();
      const opts = { [tx('Default microphone')]: '' };
      mics.forEach((m, i) => { opts[m.label || tx('Microphone {0}', i + 1)] = m.deviceId; });
      this.micOptions = opts;
      this.micDeviceCtrl.options(opts);
      if (this.mic.suspended) this.toast(tx('Click anywhere on the page to switch the mic on'));
    } catch (e) {
      console.error(e);
      this.toast(e.name === 'NotAllowedError' ? tx('Microphone permission was denied. Allow it in the address bar.') : tx('Microphone error: {0}', errorText(e)), true);
    } finally {
      this.micStarting = false;
      $('start-mic').disabled = false;
      this.micButton.disable(false);
      this.syncMic();
    }
  }
  stopMic() {
    this.mic.stop();
    this.settings.audio.autoStart = false; this.save();
    this.syncMic();
    this.applyScene();
  }
  /** Mouth level from the mic, the face tracker, or a combination of the two. */
  /** Auto-blink: a quick blink every 2–6 s, on top of tracked blinks. Returns a copy (pose is the filter's state). */
  autoBlink(pose, now) {
    if (!this.settings.tracking.autoBlink) return pose;
    const next = () => now + 2000 + Math.random() * 4000;
    this._blinkAt ||= next();
    if (now < this._blinkAt) return pose;
    if (now > this._blinkAt + 150) { this._blinkAt = next(); return pose; }
    return { ...pose, blinkL: true, blinkR: true };
  }

  updateMouth(pose, now, dt) {
    const a = this.settings.audio;
    if (a.mouthOff) { pose.mouthLevel = pose.talk = 0; $('mic').style.display = 'none'; return; }
    const micOn = this.mic.running && !this.mic.suspended;
    const faceOn = this.tracker.running && !!this.filter.expression;
    const mic = micOn ? this.gate.update(this.mic.levelDb(), a, now, dt) : 0;
    const face = faceOn ? this.faceGate.update(this.filter.expression.jaw, a, now, dt) : 0;
    const micT = micOn ? this.gate.talk : 0, faceT = faceOn ? this.faceGate.talk : 0;
    let level = 0, talk = 0;
    if (a.source === 'mic') { level = mic; talk = micT; }
    else if (a.source === 'face') { level = face; talk = faceT; }
    else if (a.source === 'either') { level = Math.max(mic, face); talk = Math.max(micT, faceT); }
    else if (micOn && faceOn) { level = Math.min(mic, face); talk = Math.min(micT, faceT); }   // both must agree
    else { level = micOn ? mic : face; talk = micOn ? micT : faceT; }   // only one available: use it
    pose.mouthLevel = level;
    pose.talk = talk;
    this.drawMouthMeter(level, this.mic.running, this.tracker.running);
  }
  drawMouthMeter(level, micRunning, faceRunning) {
    const a = this.settings.audio, el = $('mic');
    const showMic = micRunning && a.source !== 'face', showFace = faceRunning && a.source !== 'mic';
    el.style.display = showMic || showFace ? 'block' : 'none';
    if (!showMic && !showFace) return;
    const clamp = (v) => `${Math.max(0, Math.min(100, v))}%`;
    const set = (name, show, value, quiet, loud) => {
      const row = el.querySelector(`[data-m="${name}"]`);
      row.style.display = show ? 'flex' : 'none';
      if (!show) return;
      row.querySelector('.fill').style.width = clamp(value);
      row.querySelector('.tick.quiet').style.left = clamp(quiet);
      row.querySelector('.tick.loud').style.left = clamp(loud);
    };
    const db = (v) => ((v + 80) / 80) * 100;
    set('mic', showMic, db(this.gate.db), db(a.quietDb), db(a.loudDb));
    set('face', showFace, this.faceGate.jaw * 100, a.faceQuiet * 100, a.faceLoud * 100);
    const label = this.mic.suspended && showMic ? tx('click page to enable mic') : [tx('closed'), tx('talking'), tx('loud')][level];
    if (label !== this._micLabel) { $('mic-state').textContent = label; this._micLabel = label; }
  }

  /**
   * The tracking engine (~4 MB) and models load on the first webcam start, not with the page,
   * so visitors who never start the webcam don't download them.
   */
  loadTracker() {
    // Software WebGL emulates GPU shaders on the CPU, often much slower than WASM.
    const gl = this.stage.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const software = debug && /swiftshader|llvmpipe|softpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
    this.trackerReady ||= this.tracker.init(!!software).catch((e) => {
      this.trackerReady = null;   // let the next Start webcam try again
      console.error(e);
      this.status(tx('Face tracking failed to load: {0}', errorText(e)), 'err');
      throw e;
    });
    return this.trackerReady;
  }

  async applyBodyTracking() {
    const { arms: a, body } = this.settings;
    const enabled = a.enabled || body.enabled || body.legs;
    if (!this.tracker.ready) return;   // not loaded yet: applied when the webcam first starts
    try {
      if (enabled && this.tracker.body?.kind !== a.quality) this.status(tx('Loading body tracking ({0})…', a.quality), 'warn');
      await this.tracker.setPose(enabled ? a.quality : null);
      this.tracker.setHands(a.enabled && a.handAssist);
      if (!a.enabled) this.armFilter.reset();
      if (enabled && !this.tracker.running) this.status(tx('Camera off'), 'warn');
    } catch (e) {
      console.error(e);
      this.toast(tx('Body tracking failed to load: {0}', errorText(e)), true);
    }
  }

  drawPreview(pose) {
    const tr = this.settings.tracking;
    if (!tr.showPreview) return;
    const t = this.tracker;
    const lost = !t.landmarks;
    drawOverlay($('overlay'), t.frame, lost ? t.lastLandmarks : t.landmarks, { style: tr.overlay, lost });
    if (t.poseImage && tr.overlay !== 'off') {
      drawBody($('overlay'), t.poseImage, { minVisibility: this.settings.arms.minVisibility, arms: this.settings.arms.enabled ? pose.arms : null, legs: this.settings.body.legs, mirror: tr.mirror });
    }
    const deg = (r) => `${Math.round((r * 180) / Math.PI)}°`;
    const tag = $('preview-tag');
    const text = !lost
      ? tx('tracking  ·  turn {0}  nod {1}  tilt {2}', deg(pose.headYaw), deg(pose.headPitch), deg(pose.headRoll)) + (pose.blinkL || pose.blinkR ? tx('  ·  blink') : '')
      : pose.lost ? tx('face lost: holding pose') : tx('no face');
    if (tag.textContent !== text) tag.textContent = text;
    tag.classList.toggle('lost', lost);
  }

  calibrate() {
    const r = this.tracker.raw;
    const shoulders = shoulderAngles(this.tracker.poseImage, this.tracker.poseWorld, this.settings.arms.minVisibility);
    const body = bodyAngles(this.tracker.poseImage, this.tracker.poseWorld, this.settings.arms.minVisibility);
    if (!r && !shoulders) return this.toast(tx('Start the webcam and face the camera first'), true);
    const neutral = this.settings.tracking.neutral;
    if (!r) {
      neutral.shoulders = shoulders;
      if (body?.pitch != null) neutral.body = body;
      this.save();
      return this.toast(tx(body?.pitch != null ? 'Body calibrated, face unchanged' : 'Shoulders calibrated, face unchanged'));
    }
    this.settings.tracking.neutral = {
      body: body?.pitch != null ? body : neutral.body,
      shoulders: shoulders || neutral.shoulders,
      yaw: r.yaw, pitch: r.pitch, roll: r.roll, x: r.x, y: r.y,
      gazeX: r.gazeX, gazeY: r.gazeY,
      gazeLX: r.gazeLX, gazeLY: r.gazeLY, gazeRX: r.gazeRX, gazeRY: r.gazeRY, browL: r.browL, browR: r.browR, smile: r.smile, blinkL: r.blinkL, blinkR: r.blinkR };   // your resting face, for the designed face
    this.save();
    this.toast(body?.pitch != null ? tx('Face and body calibrated') : shoulders ? tx('Face and shoulders calibrated') : tx('Face calibrated'));
  }

  // ---------------------------------------------------------------- settings files
  async exportSettings() {
    const name = 'mc-skin-vtuber-studio';
    // 'minecraft-vtuber' is the file format's id, shared with the website: keep it so files move both ways.
    const out = { app: 'minecraft-vtuber', version: 2, name, settings: this.settings, skin: this.skin.dataURL, cape: this.cape?.dataURL ?? null };
    // Include an uploaded background if it's a reasonable size.
    if (this.bg.blob && this.bg.blob.size <= 20e6) {
      out.background = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(this.bg.blob); });
    }
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-') || 'avatar'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  importSettings() { $('file-settings').click(); }
  async applyImported(file) {
    try {
      if (file.size > 30e6) throw new Error(tx('that file is too big'));
      const json = JSON.parse(await file.text());
      if (!json || typeof json !== 'object') throw new Error(tx('not a settings file'));
      const imported = mergeImported(json.settings ?? json);
      // Only embedded images: a file shouldn't make the page fetch things from elsewhere.
      if (json.skin && !DATA_IMAGE.test(json.skin)) throw new Error(tx('the skin in this file is not an embedded PNG'));
      if (json.background && !/^data:(image|video)\//.test(json.background)) throw new Error(tx('the background in this file is not embedded'));
      const skin = json.skin ? await skinFromDataURL(json.skin) : null;
      const bg = json.background ? await (await fetch(json.background)).blob() : null;
      Object.assign(this.settings, imported);
      if (skin) { this.skin = skin; storeSkin(skin.dataURL); }
      if ('cape' in json) storeCape(json.cape && DATA_IMAGE.test(json.cape) ? json.cape : null);
      if (bg) {
        await saveBackgroundFile(bg);
        if (this.serverSync) await uploadBackground(bg).catch(() => {});
      }
      this.saveAndReload();
    } catch (e) { this.toast(tx('Could not import: {0}', errorText(e)), true); }
  }
  resetAll() {
    if (!confirm(tx('Reset all settings to defaults? (Your skin is kept.)'))) return;
    this.settings = DEFAULTS();
    this.newInstallDefaults();
    this.saveAndReload();
  }

  saveAndReload() {
    localStorage.setItem('mcvt.settings.v1', JSON.stringify(this.settings));
    sessionStorage.setItem('mcvt.preferLocal', '1');   // this copy is newer than the server's
    location.reload();
  }

  // ---------------------------------------------------------------- input & HUD
  setupInput() {
    $('ui-toggle').addEventListener('click', () => this.toggleUi());
    const tip = $('blink-tip');
    tip.querySelector('.x').addEventListener('click', () => tip.classList.remove('show'));
    tip.querySelector('.open').addEventListener('click', () => { tip.classList.remove('show'); this.studio.toggle(true); });
    $('btn-cam').addEventListener('click', () => this.toggleCamera());
    $('file-skin').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) this.loadSkinFile(f); e.target.value = ''; });
    $('file-cape').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) this.loadCapeFile(f); e.target.value = ''; });
    $('file-settings').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) this.applyImported(f); e.target.value = ''; });
    $('file-bg').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) this.setBackgroundFile(f); e.target.value = ''; });
    let depth = 0;
    window.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; $('drop').classList.add('show'); });
    window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').classList.remove('show'); } });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault(); depth = 0; $('drop').classList.remove('show');
      const f = e.dataTransfer.files[0];
      if (f) this.loadImageFile(f);
    });
    window.addEventListener('keydown', (e) => {
      if (e.target.matches('input:not([type=checkbox],[type=range]), select, textarea') || this.studio.open || this.editor.open) return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const key = shortcut(e.key);
      if (key === 'h') return this.toggleUi();
      if (key === 'c') return this.calibrate();
      const pose = POSES.find((p) => this.settings.poses.keys[p.id] && this.settings.poses.keys[p.id] === e.key.toLowerCase());
      if (pose) this.togglePose(pose.id);
    });
  }
  /** Preset poses: a key or the panel button turns one on; again (or another pose) turns it off. */
  togglePose(id) {
    this.poses.toggle(id);
    this.updatePoseButtons?.();
    for (const b of $('pose-list').children) {
      const on = b.dataset.pose === this.poses.active;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  /** Hide / show all controls (H, or the Hide GUI button on touch screens). */
  toggleUi() {
    const hidden = document.body.classList.toggle('hide-ui');
    $('ui-toggle').setAttribute('aria-pressed', String(hidden));
    this.stage.resize();
  }
  status(text, level = 'ok') {
    $('status-text').textContent = text;
    $('status').className = `hud ${level}`;
  }
  toast(text, error = false) {
    const t = $('toast');
    t.textContent = text;
    t.style.color = error ? '#ff8c96' : '';
    t.classList.add('show');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => t.classList.remove('show'), 2600);
  }
}

const app = new App();
window.app = app;
app.init().catch((e) => {
  console.error(e);
  // No WebGL (graphics driver broken or blocked) is the usual reason the page stops here: say what to do.
  const gl = /WebGL/i.test(e.message);
  app.status(gl ? tx('Could not start 3D graphics (WebGL). Update your graphics drivers and restart your computer, then try again.') : tx('Error: {0}', errorText(e)), 'err');
});
