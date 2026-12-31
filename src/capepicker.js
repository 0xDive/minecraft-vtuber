import { translateTemplate, tx } from './i18n.js';
// Cape selection menu: a grid of every official cape (with previews), plus
// "No cape" and "Upload your own". Capes that can't be downloaded are hidden.
import { fetchCapeCatalog, drawCapeThumb } from './cape.js';
import { loadImage } from './skin.js';

export class CapePicker {
  constructor(app) {
    this.app = app;
    this.el = document.getElementById('cape-picker');
    this.el.innerHTML = `
      <div class="fe-head"><b>🧥 Capes</b><span class="fe-sub">click one to wear it</span><button class="fe-x" title="Close">✕</button></div>
      <input class="cp-search" type="search" placeholder="Search capes…">
      <div class="cp-grid"></div>
      <p class="fe-hint cp-status">Loading capes…</p>`;
    translateTemplate(this.el);
    this.grid = this.el.querySelector('.cp-grid');
    this.statusEl = this.el.querySelector('.cp-status');
    this.el.querySelector('.fe-x').onclick = () => this.toggle(false);
    this.el.querySelector('.cp-search').oninput = (e) => this.filter(e.target.value);
    this.loaded = false;
  }

  toggle(show = this.el.style.display !== 'block') {
    this.el.style.display = show ? 'block' : 'none';
    if (show && !this.loaded) this.load();
  }

  tile(label, sub, onClick, id) {
    const b = document.createElement('button');
    b.className = 'cp-tile';
    b.dataset.id = id;
    b.dataset.search = `${label} ${sub}`.toLowerCase();
    b.title = sub ? `${label} · ${sub}` : label;
    // Names can come from a third-party API: textContent, never innerHTML.
    const c = Object.assign(document.createElement('canvas'), { width: 40, height: 64 });
    b.append(c, Object.assign(document.createElement('span'), { textContent: label }));
    b.onclick = onClick;
    this.grid.append(b);
    return b;
  }

  async load() {
    this.loaded = true;
    this.grid.innerHTML = '';
    const none = this.tile(tx('No cape'), '', () => this.app.removeCape(), 'none');
    none.querySelector('canvas').replaceWith(Object.assign(document.createElement('div'), { className: 'cp-icon', textContent: '∅' }));
    const up = this.tile(tx('Upload your own'), '64×32 PNG', () => this.app.pickCapeFile(), 'custom');
    up.querySelector('canvas').replaceWith(Object.assign(document.createElement('div'), { className: 'cp-icon', textContent: '📁' }));
    let catalog;
    try { catalog = await fetchCapeCatalog(); }
    catch (e) { this.statusEl.textContent = tx(e.message); this.loaded = false; return; }
    // Offline: only capes already downloaded are shown, so nothing waits on the network.
    const offline = catalog.offline;
    const list = offline ? catalog.capes.filter((c) => c.cached) : catalog.capes;
    let ok = 0, failed = 0;
    this.statusEl.textContent = offline ? '' : tx('Loading capes…');
    await Promise.all(list.map(async (entry) => {
      const b = this.tile(entry.name, tx(entry.group || ''), () => this.app.useOfficialCape(entry), entry.hash);
      b.disabled = true;
      try {
        drawCapeThumb(await loadImage(`/api/cape/${entry.hash}`), b.querySelector('canvas'));
        b.disabled = false; ok++;
      } catch {
        b.remove(); failed++;   // wrong/retired hash or offline
      }
    }));
    // Try the full list again next time the menu opens, in case the connection is back.
    if (offline || !ok) this.loaded = false;
    this.statusEl.textContent = offline
      ? tx('Offline. Saved capes available: {0}. You can upload your own.', ok)
      : ok
        ? tx('Official capes loaded: {0}. Cached locally.', ok) + (failed ? tx(' Failed downloads: {0}.', failed) : '')
        : tx('Could not download any capes. Is this PC online? You can still upload your own.');
    this.refresh();
  }

  filter(q) {
    q = q.trim().toLowerCase();
    for (const b of this.grid.children) b.style.display = !q || b.dataset.search.includes(q) ? '' : 'none';
  }

  /** Highlight the cape that's being worn. */
  refresh() {
    const id = this.app.settings.cape.id;
    for (const b of this.grid.children) b.classList.toggle('on', b.dataset.id === id);
  }
}
