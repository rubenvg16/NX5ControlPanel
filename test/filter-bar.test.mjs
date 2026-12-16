import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const css = read('board.css');
const html = read('index.html');
const source = read('filter-bar.js').replace(/^import .*$/gm, '').replace(/^export /gm, '');

class Node {
  children = []; events = {}; classes = new Set(); attrs = {};
  classList = { toggle: (name, on) => { if (on) this.classes.add(name); else this.classes.delete(name); }, remove: name => this.classes.delete(name) };
  constructor(tag, text = '', className) { this.tag = tag; this.textContent = text; this.className = className; }
  setAttribute(key, value) { this.attrs[key] = value; }
  getAttribute(key) { return this.attrs[key]; }
  addEventListener(key, handler) { this.events[key] = handler; }
  replaceChildren(...nodes) { this.children = nodes; }
  focus() { this.focused = true; }
}
const api = runInNewContext(`${source}; ({ filterCount, syncFilterButton, renderFilterChips, bindFilterToggle })`, {
  element: (tag, text, className) => new Node(tag, text, className),
});

test('count ignores filters that live on the bar itself, label shows « · n »', () => {
  const button = new Node('button');
  api.syncFilterButton(button, []);
  assert.equal(button.textContent, 'Filtros');
  api.syncFilterButton(button, [{ label: 'a', clear() {} }, { label: 'b', panel: false, clear() {} }, { label: 'c', clear() {} }]);
  assert.equal(button.textContent, 'Filtros · 2');
});

test('chips clear one filter, Limpiar clears all, container hides when empty', () => {
  const state = { a: 1, b: 2 };
  const calls = [];
  const filters = () => Object.keys(state).filter(key => state[key]).map(key => ({ label: `Filtro ${key}`, clear: () => { state[key] = 0; } }));
  const box = new Node('div');
  const redraw = () => api.renderFilterChips(box, filters(), { clear: () => { calls.push('render'); redraw(); }, focus: () => { calls.push('focus'); } });
  redraw();
  assert.deepEqual(box.children.map(n => n.textContent), ['× Filtro a', '× Filtro b', 'Limpiar']);
  assert.equal(box.children[0].attrs['aria-label'], 'Quitar filtro: Filtro a');
  assert.equal(box.hidden, false);
  box.children[0].events.click();
  assert.deepEqual(state, { a: 0, b: 2 });
  assert.deepEqual(calls, ['render', 'focus']);
  box.children.at(-1).events.click();
  assert.deepEqual(state, { a: 0, b: 0 });
  assert.deepEqual(box.children, []);
  assert.equal(box.hidden, true);
});

test('Filtros button toggles aria-expanded and the bar is-open class; close resets both', () => {
  const bar = new Node('div');
  const button = new Node('button');
  button.setAttribute('aria-expanded', 'false');
  const panel = api.bindFilterToggle(bar, button);
  button.events.click();
  assert.equal(button.attrs['aria-expanded'], 'true');
  assert.ok(bar.classes.has('is-open'));
  panel.close();
  assert.equal(button.attrs['aria-expanded'], 'false');
  assert.ok(!bar.classes.has('is-open'));
});

test('the three sections share one bar: search, Filtros button controlling a panel, chips', () => {
  for (const id of ['task-filters', 'directory-filters']) {
    const bar = html.slice(html.indexOf(`<div id="${id}"`)).split('hidden></div>')[0] + 'hidden';
    assert.match(bar, /class="[^"]*\bfilter-bar\b/);
    assert.match(bar, /<label class="filter-search">[^<]+<input id="[a-z-]+-search" type="search"/);
    assert.match(bar, /<button id="[a-z-]*filters-toggle" class="filters-toggle" type="button" aria-expanded="false" aria-controls="[a-z-]+">Filtros<\/button>/);
    assert.match(bar, /class="filter-chips" role="group" aria-label="Filtros activos" hidden/);
  }
  assert.match(read('calendar.js'), /'cal-filters filter-bar'/);
  assert.match(css, /\.filter-bar:not\(\.is-open\) > \.filter-panel/);
  assert.match(css, /\.filter-bar\.is-open > \.filter-panel \{ animation: fade-down/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.filter-bar\.is-open/);
});
