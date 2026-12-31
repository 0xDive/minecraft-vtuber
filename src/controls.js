import { icon } from './icons.js';
import { matchesLabel, tx } from './i18n.js';

function element(parent, tag, cls) {
  const el = document.createElement(tag);
  el.className = cls;
  parent.append(el);
  return el;
}

// Native form elements bind directly to the existing settings objects. Selects
// use indices so that numbers, booleans and device IDs retain their types.
class Control {
  constructor(parent, obj, key, min, max, step, color) {
    this.obj = obj;
    this.property = key;
    const value = obj[key];
    const type = this.type = color ? 'color' : typeof value === 'function' ? 'button'
      : min && typeof min === 'object' ? 'select' : typeof value === 'boolean' ? 'checkbox'
        : typeof value === 'number' ? 'number' : 'text';
    const row = this.el = element(parent, 'div', 'field field-' + type);
    if (type === 'button') {
      this.input = element(row, 'button', 'action');
      this.input.onclick = () => obj[key]();
      this.label = element(this.input, 'span', '');
      return;
    }
    const label = this.label = element(row, 'label', 'field-label');
    const input = this.input = element(row, type === 'select' ? 'select' : 'input', 'field-input');
    label.htmlFor = input.id = 'setting-' + ++Control.id;
    if (type === 'select') this.options(min);
    else input.type = type;
    if (type === 'number') {
      const range = this.range = element(row, 'input', 'range');
      range.type = 'range';
      range.setAttribute('aria-labelledby', label.id = input.id + '-label');
      for (const el of [range, input]) Object.assign(el, {min, max, step});
      range.oninput = () => this.set(range.valueAsNumber);
      range.onchange = () => this.finish?.(obj[key]);
      input.onkeydown = e => { if (e.key === 'Enter') input.blur(); };
      input.onchange = () => {
        if (Number.isFinite(input.valueAsNumber)) {
          range.value = input.value;
          this.set(range.valueAsNumber);
          this.finish?.(obj[key]);
        }
        this.updateDisplay();
      };
    } else {
      input.oninput = () => this.set(type === 'checkbox' ? input.checked :
        type === 'select' ? this.values[input.selectedIndex] : input.value);
      input.onchange = () => this.finish?.(obj[key]);
    }
    this.updateDisplay();
  }
  static id = 0;
  set(value) {
    this.obj[this.property] = value;
    this.updateDisplay();
    this.change?.(value);
  }
  name(label) {
    this.label.textContent = label;
    return this;
  }
  onChange(fn) { this.change = fn; return this; }
  onFinishChange(fn) { this.finish = fn; return this; }
  options(options) {
    this.values = Object.values(options);
    this.input.replaceChildren(...Object.keys(options).map((text, i) => new Option(text, i)));
    return this.updateDisplay();
  }
  disable(disabled = true) {
    this.input.disabled = disabled;
    if (this.range) this.range.disabled = disabled;
    this.el.classList.toggle('disabled', disabled);
    return this;
  }
  updateDisplay() {
    const v = this.obj[this.property];
    const input = this.input;
    if (this.type === 'checkbox') input.checked = v;
    else if (this.type === 'select') input.selectedIndex = Math.max(0, this.values.indexOf(v));
    else if (this.type !== 'button' && input.value !== String(v)) input.value = v;
    if (this.range) {
      this.range.value = v;
      const percent = 100 * (this.range.valueAsNumber - +input.min) / (input.max - input.min);
      this.range.style.setProperty('--fill', percent + '%');
    }
    return this;
  }
}

export class Group {
  constructor(container, title, symbol) {
    this.controls = [];
    this.children = [];
    this.key = title;
    if (!title) { this.body = container; return; }
    this.title = tx(title);
    this.el = element(container, 'details', 'group');
    const summary = element(this.el, 'summary', '');
    if (symbol) summary.innerHTML = icon(symbol);
    element(summary, 'span', '').textContent = this.title;
    summary.insertAdjacentHTML('beforeend', icon('down'));
    this.body = element(this.el, 'div', 'fields');
  }
  add(...args) {
    const c = new Control(this.body, ...args);
    this.controls.push(c);
    return c;
  }
  addColor(obj, key) { return this.add(obj, key, null, null, null, true); }
  addFolder(title, symbol) {
    const group = new Group(this.body, title, symbol);
    this.children.push(group);
    group.parent = this;
    return group;
  }
  destroy() {
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.el.remove();
  }
  controllersRecursive() { return this.controls.concat(this.children.flatMap(g => g.controllersRecursive())); }
  filter(query, parentMatch = false) {
    const all = !query || parentMatch || (this.title && matchesLabel(this.title, query));
    let any = false;
    for (const c of this.controls) {
      c.el.hidden = !all && !matchesLabel(c.label.textContent, query);
      any ||= !c.el.hidden;
    }
    for (const child of this.children) if (child.filter(query, all)) any = true;
    if (this.el) {
      if (query && this.beforeSearch == null) this.beforeSearch = this.el.open;
      this.el.hidden = !!query && !any;
      if (query) this.el.open = any;
      else if (this.beforeSearch != null) { this.el.open = this.beforeSearch; this.beforeSearch = null; }
    }
    return any;
  }
}

export class Inspector extends Group {
  constructor() {
    super(document.getElementById('sections'));
    this.pages = {};
  }
  page(key) {
    const panel = element(this.body, 'section', 'page');
    panel.id = 'section-' + key;
    const page = this.pages[key] = new Group(panel);
    this.children.push(page);
    return page;
  }
  restoreGroups(defaults) {
    // Store layout in this browser only. English keys survive a language change.
    const storageKey = 'mcvt.openGroups';
    const groups = this.children.flatMap(page => page.children);
    this.body.style.setProperty('--groups', groups.length);
    let saved;
    try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
    for (const group of groups) {
      group.el.open = Array.isArray(saved) ? saved.includes(group.key) : defaults.includes(group);
    }
    let previous = JSON.stringify(saved);
    const save = () => {
      if (this.searching) return;
      const updated = JSON.stringify(groups.filter(group => group.el.open).map(group => group.key));
      if (previous === updated) return;
      previous = updated;
      try { localStorage.setItem(storageKey, updated); } catch {}
    };
    for (const group of groups) group.el.addEventListener('toggle', save);
  }
  setExpanded(open) {
    for (const group of this.body.querySelectorAll('details')) group.open = open;
    this.body.scrollTop = 0;
  }
  search(query) {
    if (!this.searching && !query) return;
    if (!this.searching) this.previousScroll = this.body.scrollTop;
    this.searching = !!query;
    let found = false;
    for (const page of this.children) {
      page.body.hidden = !page.filter(query);
      if (!page.body.hidden) found = true;
    }
    document.getElementById('nothing').hidden = found;
    this.body.scrollTop = query ? 0 : this.previousScroll;
  }
}
