import { ru } from './ru.js';

// Browser preference only. Never put the interface language in an OBS packet
// or an exported avatar. English UI strings double as the fallback catalog.
const key = 'mcvt.language';
function getLanguage() {
  try { return localStorage.getItem(key) === 'en' ? 'en' : 'ru'; }
  catch { return 'ru'; }
}
export const language = getLanguage();

export function setLanguage(value) {
  try { localStorage.setItem(key, value); return getLanguage() === value; }
  catch { return false; }
}

export function tx(text, ...values) {
  const pattern = language === 'ru' && Object.hasOwn(ru, text) ? ru[text] : text;
  return values.length ? pattern.replace(/\{(\d+)\}/g, (_, i) => values[i]) : pattern;
}

// Keep settings discoverable from screenshots and guides in either language.
const aliases = new Map();
for (const [en, ruLabel] of Object.entries(ru)) {
  const [label, alias] = language === 'ru' ? [ruLabel, en] : [en, ruLabel];
  aliases.set(label, (aliases.get(label) || '') + ' ' + alias);
}
export function matchesLabel(label, query) {
  return (label + (aliases.get(label) || '')).toLowerCase().replaceAll('ё', 'е')
    .includes(query.toLowerCase().replaceAll('ё', 'е'));
}

// Only translate our own static templates, before mounting controls or
// displaying user data. Leave markup, IDs and option values untouched.
export function translateTemplate(root) {
  if (language === 'en') return;
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    const label = node.data.trim();
    if (label && Object.hasOwn(ru, label)) node.data = node.data.replace(label, () => ru[label]);
  }
  for (const el of root.querySelectorAll('[title], [placeholder], [aria-label]')) {
    for (const attr of ['title', 'placeholder', 'aria-label']) {
      if (el.hasAttribute(attr)) el.setAttribute(attr, tx(el.getAttribute(attr)));
    }
  }
}

export function shortcut(key) {
  const k = key.toLowerCase();
  return k === 'р' ? 'h' : k === 'с' ? 'c' : k;
}
