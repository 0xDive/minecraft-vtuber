import { expect, test } from 'bun:test';
import { ru } from '../src/ru.js';
import { matchesLabel, shortcut, tx } from '../src/i18n.js';
import { FACE_STATES } from '../src/faces.js';
import { POSES } from '../src/poses.js';
import { checkSkinPng, InvalidSkinFormat } from '../src/skin.js';

test('Russian messages preserve all dynamic values, including reordered numbers', () => {
  const slots = text => (text.match(/\{\d+\}/g) ?? []).sort();
  for (const [source, translation] of Object.entries(ru)) {
    expect(translation.trim().length).toBeGreaterThan(0);
    expect(slots(translation)).toEqual(slots(source));
  }
  expect(tx('Cape: {0}', 'Русский $& {0}')).toContain('Русский $& {0}');
  expect(tx('Missing {0}', 7)).toBe('Missing 7');
  expect(tx('constructor')).toBe('constructor');
});

test('pose buttons, editor states and help have Russian translations', () => {
  for (const { label, short } of POSES) {
    expect(ru[label]).toBeDefined();
    expect(ru[short]).toBeDefined();
  }
  for (const { label, help } of FACE_STATES) {
    expect(ru[label]).toBeDefined();
    expect(ru[help]).toBeDefined();
  }
});

test('settings search also accepts the other language and е for ё', () => {
  expect(matchesLabel(tx('Arm smoothing'), 'сглаживание')).toBe(true);
  expect(matchesLabel(tx('Arm smoothing'), 'Arm smoothing')).toBe(true);
  expect(matchesLabel(tx('Show FPS counter'), 'счетчик')).toBe(true);
  expect(matchesLabel(tx('Arm smoothing'), 'кисти')).toBe(false);
});

test('both keyboard layouts support calibration and hiding controls', () => {
  for (const key of 'СсCc') expect(shortcut(key)).toBe('c');
  for (const key of 'РрHh') expect(shortcut(key)).toBe('h');
  expect(shortcut('1')).toBe('1');
});

test('file drop can recognize non-skins without parsing translated errors', () => {
  expect(() => checkSkinPng(new Uint8Array(4))).toThrow(InvalidSkinFormat);
});
