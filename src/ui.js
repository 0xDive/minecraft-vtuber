import { language, setLanguage, shortcut, tx } from './i18n.js';
import { icon } from './icons.js';
import { Inspector } from './controls.js';
import { wireWorkspace } from './workspace.js';
import { POSES } from './poses.js';

export function buildGui(app) {
  const s = app.settings;
  const gui = new Inspector();
  const capture = gui.page('capture'), avatar = gui.page('avatar'), face = gui.page('face');
  const audio = gui.page('audio'), scene = gui.page('scene'), gestures = gui.page('gestures');
  const obs = gui.page('obs'), prefs = gui.page('sliders');
  const rebuild = () => { app.rebuildModel(); app.save(); };
  const relight = () => { app.applyLighting(); app.save(); };
  const rescene = () => { app.applyScene(); app.save(); };
  const save = () => app.save();

  const general = prefs.addFolder('Interface', 'sliders');
  const locale = { language };
  general.add(locale, 'language', { 'Русский': 'ru', English: 'en' }).name(tx('Language')).onChange(value => {
    if (value === language) return;
    if (setLanguage(value)) {
      app.pushState(true);
      app.saveAndReload();
    } else {
      locale.language = language;
      app.refreshGui();
      app.toast(tx('Could not save language. Allow site storage in your browser.'), true);
    }
  });

  // ---- Inputs (webcam and microphone)
  const fIn = capture.addFolder('Camera', 'camera');
  const devices = audio.addFolder('Microphone', 'mic');
  const restartCam = () => { save(); if (app.tracker.running) app.startCamera(); };
  app.deviceCtrl = fIn.add(s.tracking, 'deviceId', app.camOptions || { [tx('Default camera')]: '' }).name(tx('Camera')).onChange(restartCam);
  const rate = fIn.add(s.perf, 'cameraFps', { [tx('30 fps')]: 30, [tx('60 fps (if your webcam supports it)')]: 60 }).name(tx('Webcam frame rate')).onChange(restartCam);
  const resolution = fIn.add(s.perf, 'cameraRes', { '640×480': '480p', '1280×720': '720p' }).name(tx('Webcam resolution')).onChange(restartCam);
  fIn.body.classList.add('camera-fields');
  for (const control of [rate, resolution]) control.el.classList.add('half');
  app.micDeviceCtrl = devices.add(s.audio, 'deviceId', app.micOptions || { [tx('Default microphone')]: '' }).name(tx('Microphone')).onChange(() => { save(); if (app.mic.running) app.startMic(); });
  app.micButton = devices.add({ toggle: () => app.toggleMic() }, 'toggle').name(tx(app.mic.running ? 'Stop microphone' : 'Start microphone'));
  devices.add(s.audio, 'noiseSuppression').name(tx('Noise suppression')).onChange(() => { save(); if (app.mic.running) app.startMic(); });

  // ---- Skin
  const fSkin = avatar.addFolder('Skin', 'avatar');
  fSkin.add({ upload: () => app.pickSkinFile() }, 'upload').name(tx('Upload skin PNG…'));
  fSkin.add(s.skin, 'arms', { [tx('Auto-detect')]: 'auto', [tx('Classic (4px)')]: 'classic', [tx('Slim (3px)')]: 'slim' }).name(tx('Arm width')).onChange(rebuild);
  fSkin.add({ reset: () => app.resetSkin() }, 'reset').name(tx('Use default skin'));

  // ---- Cape
  const fCape = avatar.addFolder('Cape', 'person');
  fCape.add({ open: () => app.capePicker.toggle(true) }, 'open').name(tx('Choose cape…'));
  fCape.add({ upload: () => app.pickCapeFile() }, 'upload').name(tx('Upload cape PNG…'));
  fCape.add(s.cape, 'name').name(tx('Wearing')).disable();
  fCape.add(s.cape, 'show').name(tx('Show cape')).onChange(save);
  fCape.add(s.cape, 'tilt', 0, 30, 0.5).name(tx('Hang angle (°)')).onChange(save);
  fCape.add(s.cape, 'thickness', 0, 2, 0.05).name(tx('Thickness (px)')).onChange(save);
  fCape.add(s.cape, 'physics', 0, 3, 0.05).name(tx('Swing (0 = stiff)')).onChange(save);
  fCape.add({ remove: () => app.removeCape() }, 'remove').name(tx('Remove cape'));

  // ---- Model
  const fModel = avatar.addFolder('Model', 'sliders');
  fModel.add(s.model, 'showOuter').name(tx('Outer layer (hat/jacket)')).onChange(rebuild);
  fModel.add(s.model, 'transparent').name(tx('Transparent pixels')).onChange(rebuild);
  fModel.add(s.model, 'outerStyle', { [tx('3D voxels')]: 'voxel', [tx('Flat (vanilla)')]: 'flat' }).name(tx('Outer layer style')).onChange(rebuild);
  fModel.add(s.model, 'outerThickness', 0.25, 2, 0.05).name(tx('Outer layer depth')).onChange(() => app.rebuildModel()).onFinishChange(rebuild);
  fModel.add(s.model, 'shading', { [tx('Lit')]: 'lit', [tx('Unlit (flat colours)')]: 'unlit' }).name(tx('Shading')).onChange(rebuild);
  fModel.add(s.model, 'roughness', 0, 1, 0.01).name(tx('Surface roughness')).onChange(rebuild);
  fModel.add(s.model, 'showLegs').name(tx('Show legs')).onChange(rebuild);
  fModel.add(s.model, 'elbows').name(tx('Bendable elbows')).onChange(() => { armControls(); rebuild(); });
  fModel.add(s.model, 'elbowRow', 1, 10, 1).name(tx('Elbow joint row (0 = shoulder)')).onChange(rebuild);
  fModel.add(s.model, 'hair').name(tx('Hair motion (head outer layer)')).onChange(rebuild);
  fModel.add(s.model, 'hairAmount', 0, 3, 0.05).name(tx('Hair motion amount')).onChange(save);
  fModel.add(s.model, 'scale', 0.3, 3, 0.01).name(tx('Model scale')).onChange(rebuild);

  // ---- Faces
  const fFace = face.addFolder('Expressions (faces)', 'face');
  fFace.add({ open: () => app.studio.toggle(true) }, 'open').name(tx('Open face designer'));
  app.rigCtrls = [fFace.add(s.face.rig, 'useEyes').name(tx('Use designed eyes')).onChange(save), fFace.add(s.face.rig, 'useMouth').name(tx('Use designed mouth')).onChange(save)];
  fFace.add({ open: () => app.editor.toggle(true) }, 'open').name(tx('Simple face editor (paints the skin)'));

  // ---- Nametag
  const fTag = avatar.addFolder('Nametag', 'keyboard');
  fTag.add(s.nametag, 'enabled').name(tx('Show nametag')).onChange(save);
  fTag.add(s.nametag, 'text').name(tx('Name')).onChange(save);
  fTag.add(s.nametag, 'mode', {
    [tx('Static (billboard)')]: 'static',
    [tx('Rotate (follow head yaw)')]: 'rotate',
    [tx('Flat 3D (attached to head)')]: 'flat3d',
  }).name(tx('Attach mode')).onChange(save);
  fTag.add(s.nametag, 'font', { 'Minecraft': 'minecraft', [tx('Clean')]: 'clean' }).name(tx('Font')).onChange(save);
  fTag.add(s.nametag, 'scale', 0.3, 3, 0.05).name(tx('Size')).onChange(save);
  fTag.add(s.nametag, 'offsetY', 0, 24, 0.5).name(tx('Height above head')).onChange(save);
  fTag.add(s.nametag, 'fontSize', 16, 128, 1).name(tx('Text sharpness')).onChange(save);
  fTag.addColor(s.nametag, 'color').name(tx('Text colour')).onChange(save);
  fTag.addColor(s.nametag, 'bgColor').name(tx('Background colour')).onChange(save);
  fTag.add(s.nametag, 'bgAlpha', 0, 1, 0.01).name(tx('Background opacity')).onChange(save);
  fTag.add(s.nametag, 'shadow').name(tx('Text drop shadow')).onChange(save);

  const fMic = audio.addFolder('Mouth (mic + face)', 'audio');
  fMic.add(s.audio, 'mouthOff').name(tx('Disable mouth')).onChange(save);
  fMic.add(s.audio, 'source', {
    [tx('Mic or face (either opens it)')]: 'either',
    [tx('Mic and face must agree')]: 'both',
    [tx('Microphone only')]: 'mic',
    [tx('Face tracking only')]: 'face',
  }).name(tx('Mouth source')).onChange(save);
  fMic.add(s.audio, 'gain', -20, 30, 0.5).name(tx('Mic boost (dB)')).onChange(save);
  fMic.add(s.audio, 'quietDb', -90, -5, 0.5).name(tx('Talking threshold (dB)')).onChange(save);
  fMic.add(s.audio, 'loudDb', -80, 0, 0.5).name(tx('Loud threshold (dB)')).onChange(save);
  fMic.add(s.audio, 'faceQuiet', 0.02, 0.9, 0.01).name(tx('Face: talking threshold')).onChange(save);
  fMic.add(s.audio, 'faceLoud', 0.05, 1, 0.01).name(tx('Face: wide-open threshold')).onChange(save);
  fMic.add(s.audio, 'holdMs', 0, 500, 10).name(tx('Keep mouth open (ms)')).onChange(save);

  // ---- Tracking
  const motion = capture.addFolder('Motion', 'capture');
  motion.add(s.tracking, 'response', { [tx('Adaptive')]: 'adaptive', [tx('Classic')]: 'classic' }).name(tx('Response')).onChange(save);
  const reTrack = () => { save(); app.applyBodyTracking(); };
  fIn.add(s.tracking, 'mirror').name(tx('Mirror (like a mirror)')).onChange(save);
  fIn.add(s.tracking, 'showPreview').name(tx('Show webcam preview')).onChange(() => { app.applyScene(); save(); });
  motion.add(s.tracking, 'smoothing', 0, 0.95, 0.01).name(tx('Head smoothing')).onChange(save);
  motion.add(s.arms, 'enabled').name(tx('Track arms')).onChange(reTrack);
  motion.add(s.arms, 'smoothing', 0, 0.95, 0.01).name(tx('Arm smoothing')).onChange(save);
  motion.add(s.arms, 'handAssist').name(tx('Wrist assist')).onChange(reTrack);
  motion.add(s.arms, 'straight').name(tx('Straight arms (no twist)')).onChange(() => { armControls(); save(); });
  const calibrate = fIn.add({ run: () => app.calibrate() }, 'run').name(tx('Calibrate')).input;
  calibrate.id = 'btn-cal';
  calibrate.title = tx('Look straight at the camera, then press. Keyboard: C');
  calibrate.insertAdjacentHTML('afterbegin', icon('target'));
  calibrate.insertAdjacentHTML('beforeend', '<kbd>C</kbd>');
  const body = capture.addFolder('Body and legs', 'person');
  body.add(s.body, 'enabled').name(tx('Track torso')).onChange(reTrack);
  body.add(s.arms, 'shoulders', 0, 1, 0.05).name(tx('Shoulder tracking')).onChange(save);
  body.add(s.body, 'turn', 0, 1, 0.05).name(tx('Hip rotation')).onChange(save);
  body.add(s.body, 'tilt', 0, 1, 0.05).name(tx('Torso lean')).onChange(save);
  body.add(s.body, 'legs').name(tx('Track legs')).onChange(enabled => {
    if (enabled) s.model.showLegs = true;
    app.rebuildModel();
    app.refreshGui();
    reTrack();
  });
  body.add(s.body, 'smoothing', 0, 1, 0.05).name(tx('Body smoothing')).onChange(save);
  const fTrack = capture.addFolder('Face tracking', 'face');
  fTrack.add(s.tracking, 'overlay', { [tx('Face outline')]: 'contours', [tx('Full mesh')]: 'mesh', [tx('Points')]: 'points', [tx('Off')]: 'off' }).name(tx('Tracking overlay')).onChange(save);
  fTrack.add(s.tracking, 'previewSize', { [tx('Small')]: 'small', [tx('Medium')]: 'medium', [tx('Large')]: 'large' }).name(tx('Preview size')).onChange(() => { app.applyScene(); save(); });
  fTrack.add(s.tracking, 'previewOnStream').name(tx('Keep preview when UI hidden')).onChange(() => { app.applyScene(); save(); });
  fTrack.add(s.tracking, 'headSensitivity', 0.2, 2.5, 0.05).name(tx('Head sensitivity')).onChange(save);
  fTrack.add(s.tracking, 'maxSpeed', 1, 20, 0.5).name(tx('Max head turn speed')).onChange(save);
  fTrack.add(s.tracking, 'returnAfter', 0, 30, 0.5).name(tx('Face lost: re-centre after (s, 0 = never)')).onChange(save);
  fTrack.add(s.tracking, 'pitchInvert').name(tx('Invert nod')).onChange(save);
  fTrack.add(s.tracking, 'bodyFollow', 0, 0.8, 0.01).name(tx('Body follows head')).onChange(save);
  fTrack.add(s.tracking, 'lean', 0, 3, 0.05).name(tx('Lean amount')).onChange(save);
  fTrack.add(s.tracking, 'blinkThreshold', 0.1, 0.9, 0.01).name(tx('Blink threshold')).onChange(save);
  const winksCtrl = fTrack.add(s.tracking, 'winks').name(tx('Separate eyes (winks)')).onChange(save);
  fTrack.add(s.tracking, 'autoBlink').name(tx('Auto-blink')).onChange(save);
  fTrack.add(s.tracking, 'detectBlinks').name(tx('Detect my blinks')).onChange(save);

  // ---- Arms
  const fArms = capture.addFolder('Arm & hand tracking', 'gestures');
  const maxBend = fArms.add(s.arms, 'maxBend', 10, 125, 5).name(tx('Max elbow bend (°)')).onChange(save);
  fArms.add(s.arms, 'quality', { [tx('Lite (fast)')]: 'lite', [tx('Full (more accurate)')]: 'full' }).name(tx('Body tracker')).onChange(reTrack);
  const aim = fArms.add(s.arms, 'aim', { [tx('Shoulder -> wrist')]: 'wrist', [tx('Shoulder -> elbow')]: 'elbow' }).name(tx('Straight arm points at')).onChange(save);
  const twist = fArms.add(s.arms, 'handTwist').name(tx('Follow palm rotation')).onChange(() => { armControls(); save(); });
  const twistAmount = fArms.add(s.arms, 'twistAmount', 0, 1.5, 0.05).name(tx('Twist amount')).onChange(save);
  const twistOffset = fArms.add(s.arms, 'twistOffset', -180, 180, 5).name(tx('Hand twist offset (°)')).onChange(save);
  fArms.add(s.arms, 'depth', 0, 1.5, 0.05).name(tx('Forward/back reach')).onChange(save);
  fArms.add(s.arms, 'minVisibility', 0.2, 0.95, 0.01).name(tx('Visibility needed')).onChange(save);

  // ---- Preset poses
  const fPoses = gestures.addFolder('Preset poses', 'gestures');
  const poseButtons = POSES.map((p) => fPoses.add({ go: () => app.togglePose(p.id) }, 'go'));
  app.updatePoseButtons = () => poseButtons.forEach((c, i) => {
    const p = POSES[i], key = s.poses.keys[p.id];
    const label = tx(p.label);
    const badge = document.querySelector('#pose-list [data-pose="' + p.id + '"] kbd');
    if (badge) badge.textContent = key.toUpperCase();
    c.name((app.poses.active === p.id ? tx('Stop: {0}', label) : label) + (key ? `  [${key.toUpperCase()}]` : ''));
  });
  const fKeys = fPoses.addFolder('Change keys (H and C are taken)');
  for (const p of POSES) {
    const ctrl = fKeys.add(s.poses.keys, p.id).name(tx(p.label)).onFinishChange((v) => {
      let k = String(v ?? '').trim().slice(-1).toLowerCase();
      if (['h', 'c'].includes(shortcut(k))) { app.toast(tx('{0} is already used (H hides the panel, C calibrates)', k.toUpperCase()), true); k = ''; }
      s.poses.keys[p.id] = k;
      ctrl.updateDisplay(); app.updatePoseButtons(); save();
    });
  }
  app.updatePoseButtons();

  // ---- Animation
  const fAnim = gestures.addFolder('Idle animation', 'person');
  fAnim.add(s.animation, 'breathing', 0, 3, 0.05).name(tx('Breathing')).onChange(save);
  fAnim.add(s.animation, 'idleSway', 0, 3, 0.05).name(tx('Arm sway')).onChange(save);
  fAnim.add(s.animation, 'talkBob', 0, 3, 0.05).name(tx('Talking head bob')).onChange(save);
  const restBend = fAnim.add(s.animation, 'elbowBend', 0, 120, 1).name(tx('Resting elbow bend (°)')).onChange(save);
  function armControls() {
    const hinged = !s.arms.straight && s.model.elbows;
    maxBend.disable(!hinged);
    restBend.disable(!hinged);
    aim.disable(hinged);
    twist.disable(s.arms.straight);
    twistAmount.disable(s.arms.straight || !s.arms.handTwist);
    twistOffset.disable(s.arms.straight || !s.arms.handTwist);
  }
  armControls();

  // ---- Lighting
  const fLight = scene.addFolder('Lighting', 'sun');
  fLight.add(s.lighting, 'exposure', 0.2, 2.5, 0.01).name(tx('Exposure')).onChange(relight);
  fLight.addColor(s.lighting, 'ambientColor').name(tx('Ambient colour')).onChange(relight);
  fLight.add(s.lighting, 'ambientIntensity', 0, 3, 0.01).name(tx('Ambient intensity')).onChange(relight);
  fLight.addColor(s.lighting, 'skyColor').name(tx('Sky colour')).onChange(relight);
  fLight.addColor(s.lighting, 'groundColor').name(tx('Ground bounce colour')).onChange(relight);
  fLight.add(s.lighting, 'hemiIntensity', 0, 3, 0.01).name(tx('Sky/ground intensity')).onChange(relight);
  fLight.add(s.lighting, 'shadows').name(tx('Shadows')).onChange(relight);
  fLight.add(s.lighting, 'shadowStrength', 0, 1, 0.01).name(tx('Shadow strength')).onChange(relight);
  fLight.add(s.lighting, 'showHelpers').name(tx('Show light positions')).onChange(relight);
  fLight.add({ add: () => addLight('directional') }, 'add').name(tx('+ Add directional light'));
  fLight.add({ add: () => addLight('point') }, 'add').name(tx('+ Add point light'));
  const lightFolders = [];
  function addLight(type) {
    s.lighting.lights.push({ name: `${type === 'point' ? 'Point' : 'Directional'} light ${s.lighting.lights.length + 1}`, type, color: '#ffffff', intensity: type === 'point' ? 1.5 : 1, x: 20, y: 30, z: 30, castShadow: false, range: 0 });
    relight(); renderLights();
  }
  function renderLights() {
    while (lightFolders.length) lightFolders.pop().destroy();
    s.lighting.lights.forEach((l, i) => {
      if (l.enabled === undefined) l.enabled = true;
      const generated = /^(Point|Directional) light (\d+)$/.exec(l.name);
      const label = generated ? tx(generated[1] + ' light {0}', generated[2]) : tx(l.name);
      const f = fLight.addFolder(tx('Light: {0}', label));
      lightFolders.push(f);
      f.add(l, 'enabled').name(tx('On')).onChange(relight);
      f.addColor(l, 'color').name(tx('Colour')).onChange(relight);
      f.add(l, 'intensity', 0, 6, 0.01).name(tx('Intensity')).onChange(relight);
      f.add(l, 'x', -100, 100, 0.5).name(tx('Position X (left/right)')).onChange(relight);
      f.add(l, 'y', -20, 120, 0.5).name(tx('Position Y (height)')).onChange(relight);
      f.add(l, 'z', -100, 100, 0.5).name(tx('Position Z (front/back)')).onChange(relight);
      f.add(l, 'castShadow').name(tx('Casts shadows')).onChange(relight);
      if (l.type === 'point') f.add(l, 'range', 0, 200, 1).name(tx('Range (0 = infinite)')).onChange(relight);
      f.add({ rm: () => { s.lighting.lights.splice(i, 1); relight(); renderLights(); } }, 'rm').name(tx('Remove light'));
    });
  }
  app.renderLights = renderLights;
  renderLights();

  // ---- Scene
  const fScene = scene.addFolder('Scene & camera', 'scene');
  fScene.add(s.scene, 'background', { [tx('Solid colour')]: 'color', [tx('Image / video')]: 'image', [tx('Green screen')]: 'green', [tx('Transparent')]: 'transparent' }).name(tx('Background')).onChange((v) => { rescene(); if (v === 'image' && !app.bg.hasSource(s.scene)) app.pickBackgroundFile(); });
  fScene.addColor(s.scene, 'bgColor').name(tx('Background colour')).onChange(rescene);
  fScene.add({ up: () => app.pickBackgroundFile() }, 'up').name(tx('Upload background image / video…'));
  fScene.add(s.scene, 'bgFit', { [tx('Fill (crop)')]: 'cover', [tx('Fit (letterbox)')]: 'contain', [tx('Stretch')]: 'stretch', [tx('Centre (original size)')]: 'center', [tx('Tile')]: 'tile' }).name(tx('Image fit')).onChange(rescene);
  fScene.add(s.scene, 'bgBlur', 0, 30, 0.5).name(tx('Image blur')).onChange(rescene);
  fScene.add(s.scene, 'bgDim', 0, 0.9, 0.01).name(tx('Image darken')).onChange(rescene);
  fScene.add({ rm: () => app.removeBackground() }, 'rm').name(tx('Remove background image'));
  fScene.add(s.scene, 'floor').name(tx('Floor shadow')).onChange(rescene);
  fScene.add(s.scene, 'fov', 10, 70, 1).name(tx('Field of view')).onChange(rescene);
  fScene.add({ v: () => app.setView('head') }, 'v').name(tx('View: head close-up'));
  fScene.add({ v: () => app.setView('upper') }, 'v').name(tx('View: upper body'));
  fScene.add({ v: () => app.setView('full') }, 'v').name(tx('View: full body'));
  fScene.add(s.scene, 'lockCamera').name(tx('Lock camera (no drag)')).onChange(rescene);
  app.followCtrl = fScene.add(s.scene, 'follow').name(tx('Camera follows your face')).onChange((v) => {
    if (v) app.anchorFollow(); else s.scene.camera = app.stage.getCamera();
    rescene();
  });

  // ---- Performance
  const fPerf = prefs.addFolder('Performance', 'gauge');
  const perf = () => { app.applyPerf(); save(); };
  fPerf.add(s.perf, 'showFps').name(tx('Show FPS counter')).onChange(perf);
  fPerf.add({ go: () => app.fastPreset() }, 'go').name(tx('Fast preset (slower PCs)'));
  fPerf.add(s.perf, 'bodyEvery', { [tx('Every frame')]: 1, [tx('Every 2nd frame')]: 2, [tx('Every 3rd frame')]: 3 }).name(tx('Arm tracking runs')).onChange(perf);
  fPerf.add(s.perf, 'renderScale', 0.25, 1, 0.05).name(tx('Render resolution')).onChange(perf);
  fPerf.add(s.perf, 'fpsCap', 30, 240, 5).name(tx('Max render FPS')).onChange(perf);
  fPerf.add(s.perf, 'shadowSize', { [tx('Low (512)')]: 512, [tx('Medium (1024)')]: 1024, [tx('High (2048)')]: 2048, [tx('Ultra (4096)')]: 4096 }).name(tx('Shadow quality')).onChange(relight);

  // ---- OBS
  const fObs = obs.addFolder('OBS (Browser Source)', 'obs');
  const obsInfo = { status: '', url: '' };
  const statusCtrl = fObs.add(obsInfo, 'status').name(tx('Overlays in OBS')).disable();
  const urlCtrl = fObs.add(obsInfo, 'url').name(tx('Browser Source URL'));
  urlCtrl.input.readOnly = true;
  urlCtrl.el.classList.add('wide-field');
  app.obsStatus = () => {
    const l = app.link;
    if (!l) obsInfo.status = app.hostedObs ? tx('off until you copy the overlay URL') : tx('needs the local server');
    else if (!l.connected && !app.overlays) obsInfo.status = l.constructor.name === 'Link' ? tx('server not reachable') : tx('connecting…');
    else if (!app.overlays) obsInfo.status = tx('none connected');
    else {
      const how = l.direct === undefined ? '' : l.direct >= app.overlays ? tx(' (direct)') : tx(' (relayed, lower frame rate)');
      obsInfo.status = tx('{0} connected', app.overlays) + how;
    }
    obsInfo.url = app.overlayUrl || (app.hostedObs ? tx('(press Copy overlay URL)') : tx('(run the local server)'));
    document.getElementById('obs-link').classList.toggle('connected', app.overlays > 0);
    document.getElementById('obs-count').textContent = app.overlays;
    statusCtrl.updateDisplay(); urlCtrl.updateDisplay();
  };
  app.obsStatus();
  fObs.add({ copy: () => app.copyOverlayUrl() }, 'copy').name(tx('Copy overlay URL'));
  for (const url of app.lanUrls || []) {
    fObs.add({ copy: () => app.copyOverlayUrl(url) }, 'copy').name(tx('Copy LAN overlay · {0}', new URL(url).hostname));
  }
  if (app.hostedObs) fObs.add({ x: () => app.newOverlayLink() }, 'x').name(tx('New overlay link (if it leaked)'));
  if (app.lanUrls?.length) fObs.add(s.obs, 'bufferMs', 0, 80, 5).name(tx('LAN motion buffer (ms)')).onChange(save);
  fObs.add(s.obs, 'transparent').name(tx('Transparent background in OBS')).onChange(save);
  // The overlay in its own window, on green, for Window Capture (OBS, Discord, Zoom, ...).
  fObs.add({ x: () => window.open('/overlay?green', 'output', 'width=1280,height=720') }, 'x').name(tx('Open output window'));

  // ---- Accessibility
  const fA11y = prefs.addFolder('Accessibility', 'person');
  // Clamped: a settings file with a huge size would push the slider (and Reset) off the screen.
  const textSize = () => document.documentElement.style.setProperty('--ui-scale', Math.min(2, Math.max(0.8, +s.accessibility.textSize || 1)));
  general.add(s.accessibility, 'textSize', 0.8, 2, 0.05).name(tx('Text size')).onChange(() => { textSize(); save(); });
  textSize();
  // For people with one eye: it drives both of the avatar's eyes, so there are no separate winks to track.
  const oneEye = () => winksCtrl.disable(!!s.accessibility.oneEye);
  fA11y.add(s.accessibility, 'oneEye', { [tx('Both eyes')]: '', [tx('My left eye only')]: 'left', [tx('My right eye only')]: 'right' })
    .name(tx('Eye tracking')).onChange(() => { oneEye(); save(); });
  oneEye();

  // ---- Presets
  const fPre = prefs.addFolder('Save / load files', 'folder');
  fPre.add({ x: () => app.exportSettings() }, 'x').name(tx('Export settings file'));
  fPre.add({ x: () => app.importSettings() }, 'x').name(tx('Import settings file'));
  fPre.add({ x: () => app.resetAll() }, 'x').name(tx('Reset everything'));

  gui.shortcutGroup = fKeys;

  scene.body.prepend(fScene.el);
  gui.restoreGroups([fIn, motion, fSkin]);
  wireWorkspace(app, gui);
  return gui;
}
