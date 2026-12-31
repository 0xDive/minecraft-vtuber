import { tx } from './i18n.js';
import { icon } from './icons.js';
import { POSES } from './poses.js';
import { CAMERA_PRESETS } from './scene.js';

const $ = id => document.getElementById(id);
const pages = { capture: 'Capture', avatar: 'Avatar', face: 'Face', audio: 'Sound', scene: 'Scene', gestures: 'Poses', obs: 'OBS', sliders: 'Settings' };

// A thumbnail samples the current skin's face, jacket and sleeves, including
// the outer layer. No additional WebGL contexts or animation loops.
export function drawPoses(skin) {
  const arms = [[2.55,0], [2.4,-2.4], [2.85,-2.85], [-1.25,1.25], [-1.65,0], [-2.15,0], [1.32,-1.32], [-1.05,1.05]];
  document.querySelectorAll('#pose-list canvas').forEach((canvas, i) => {
    const ctx = canvas.getContext('2d'), s = skin.scale;
    ctx.clearRect(0,0,96,80);
    ctx.save();
    ctx.scale(4,4);
    ctx.imageSmoothingEnabled = false;
    const paint = (u,v,w,h,x,y,a,b) => ctx.drawImage(skin.canvas,u*s,v*s,w*s,h*s,x,y,a,b);
    const sleeve = side => {
      ctx.save();
      ctx.translate(side ? 16.5 : 7.5, 13);
      ctx.rotate(arms[i][side]);
      for (const [u,v] of side ? [[36,52],[52,52]] : [[44,20],[44,36]]) paint(u,v,skin.slim ? 3 : 4,12,-1.5,-1,3,9);
      paint(side ? 36 : 44,side ? 61 : 29,3,3,-1.5,6,3,2);
      ctx.restore();
    };
    if (i===1) { sleeve(0); sleeve(1); }
    for (const v of [20,36]) paint(20,v,8,12,8,11,8,12);
    ctx.save();
    ctx.translate(12,7);
    ctx.rotate([-.14,.13,0,0,.18,.3,-.08,0][i]);
    for (const u of [8,40]) paint(u,8,8,8,-5,-5,10,10);
    ctx.restore();
    if (i!==1) { sleeve(0); sleeve(1); }
    ctx.restore();
  });
}

export function wireWorkspace(app, gui) {
  for (const node of document.querySelectorAll('[data-icon]')) node.innerHTML = icon(node.dataset.icon);
  for (const button of document.querySelectorAll('button[title]:has(i):not(:has(span))')) button.setAttribute('aria-label', button.title);
  const mobile = matchMedia('(max-width: 860px)');
  const search = $('find');
  const sections = gui.body;
  let active, jumpTop, beforeSearch;

  function mark(key) {
    if (active === key) return;
    active = key;
    for (const button of $('rail').children) {
      if (button.dataset.page === key) button.setAttribute('aria-current', 'location');
      else button.removeAttribute('aria-current');
    }
  }

  function syncScroll() {
    if (!sections.clientHeight || gui.searching || sections.scrollTop === jumpTop) return;
    jumpTop = undefined;
    const top = sections.getBoundingClientRect().top + 20;
    const current = Object.keys(pages).find(key => gui.pages[key].body.getBoundingClientRect().bottom > top);
    mark(current);
  }

  function filter() {
    const query = search.value.trim();
    if (query && !gui.searching) beforeSearch = active;
    gui.search(query);
    $('fold-actions').hidden = !!query;
    if (query) mark(null);
    else {
      mark(beforeSearch ?? active);
      beforeSearch = undefined;
      syncScroll();
    }
  }

  function jump(key) {
    document.body.classList.remove('collapsed');
    search.value = '';
    filter();
    const panel = gui.pages[key].body;
    panel.querySelector('details').open = true;
    sections.scrollTop += panel.getBoundingClientRect().top - sections.getBoundingClientRect().top;
    // Near the end the requested group may not fit at the top. Keep its
    // shortcut highlighted until the user actually scrolls the panel.
    jumpTop = sections.scrollTop;
    mark(key);
  }

  for (const [key,label] of Object.entries(pages)) {
    const button = document.createElement('button');
    button.dataset.page = key;
    button.innerHTML = icon(key);
    button.append(tx(label));
    const panel = gui.pages[key].body;
    panel.setAttribute('aria-label', tx(label));
    button.setAttribute('aria-controls', panel.id);
    button.onclick = () => jump(key);
    $('rail').append(button);
  }
  function close() { document.body.classList.add('collapsed'); }
  mark('capture');
  if (mobile.matches) close();
  mobile.onchange = () => document.body.classList.toggle('collapsed', mobile.matches);
  sections.addEventListener('scroll', syncScroll);
  sections.addEventListener('toggle', syncScroll, true);
  $('collapse').onclick = close;
  $('obs-link').onclick = () => jump('obs');
  $('keys').onclick = () => {
    jump('gestures');
    gui.shortcutGroup.el.open = true;
    gui.shortcutGroup.controls[0].input.focus();
  };
  for (const id of ['fold', 'unfold']) {
    $(id).onclick = () => {
      jumpTop = undefined;
      gui.setExpanded(id === 'unfold');
      syncScroll();
    };
  }
  $('start-mic').onclick = () => app.toggleMic();
  $('expand').onclick = () => app.toggleUi();
  $('grid').onclick = () => $('grid').setAttribute('aria-pressed', $('viewport').classList.toggle('grid-on'));
  $('frame-rate').onclick = () => {
    app.settings.perf.showFps = !app.settings.perf.showFps;
    app.applyPerf(); app.refreshGui(); app.save();
  };
  $('frame-rate').title = tx('Show FPS counter');
  let view = 'full';
  const views = document.querySelectorAll('[data-view]');
  function syncView() {
    const cam = app.stage.getCamera();
    for (const b of views) {
      const match = JSON.stringify(cam) === JSON.stringify(CAMERA_PRESETS[b.dataset.view]);
      b.setAttribute('aria-pressed', match);
      if (match) view = b.dataset.view;
    }
  }
  for (const b of views) b.onclick = () => app.setView(b.dataset.view);
  $('recenter').onclick = () => app.setView(view);
  app.stage.controls.addEventListener('end', syncView);
  app.syncView = syncView;
  syncView();
  search.oninput = filter;
  document.addEventListener('keydown', e => {
    if (app.studio.open || app.editor.open || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/' && !e.target.matches('input:not([type=checkbox],[type=range]), select, textarea')) {
      e.preventDefault();
      if (document.body.classList.contains('hide-ui')) app.toggleUi();
      document.body.classList.remove('collapsed');
      search.focus();
    }
    if (e.key === 'Escape') {
      if (search.value) {
        e.preventDefault();
        search.value = '';
        filter();
        search.focus();
      }
      else if (e.target === search) search.blur();
      else if (document.body.classList.contains('hide-ui')) app.toggleUi();
      else if (mobile.matches) close();
    }
  });
  const list = $('pose-list');
  for (const p of POSES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.pose = p.id;
    b.setAttribute('aria-pressed', 'false');
    b.title = tx(p.label);
    b.innerHTML = '<canvas width="96" height="80"></canvas><kbd></kbd>';
    b.append(tx(p.short));
    b.onclick = () => app.togglePose(p.id);
    list.append(b);
  }
  app.updatePoseButtons();
  drawPoses(app.skin);
  app.syncMic = () => {
    const mic = $('start-mic');
    mic.setAttribute('aria-pressed',app.mic.running);
    mic.title = tx(app.mic.running ? 'Stop microphone' : 'Start microphone');
    mic.setAttribute('aria-label',mic.title);
    app.micButton.name(mic.title);
  };
  app.syncMic();
  app.setCamButton();
}
