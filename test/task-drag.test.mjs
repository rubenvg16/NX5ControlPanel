import assert from 'node:assert/strict';
import test from 'node:test';
import { attachTaskDrag } from '../public/task-drag.js';

class Node {
  constructor(tag = 'div', attrs = {}) {
    this.tagName = tag.toUpperCase(); this.attrs = { ...attrs }; this.children = []; this.listeners = new Map(); this.style = {}; this.disabled = false; this.hidden = false;
    this.dataset = new Proxy({}, { get: (_, key) => this.attrs['data-' + key.replace(/[A-Z]/g, value => '-' + value.toLowerCase())], set: (_, key, value) => { this.attrs['data-' + key.replace(/[A-Z]/g, value => '-' + value.toLowerCase())] = String(value); return true; } });
    this.classes = new Set(); this.classList = { add: (...names) => names.forEach(name => this.classes.add(name)), remove: (...names) => names.forEach(name => this.classes.delete(name)), toggle: (name, active) => active ? this.classes.add(name) : this.classes.delete(name), contains: name => this.classes.has(name) };
  }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(listener => listener !== fn)); }
  emit(type, props = {}) { const event = { target: this, preventDefault() { this.defaultPrevented = true; }, ...props }; for (const fn of this.listeners.get(type) ?? []) fn(event); return event; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector) { return selector.split(',').some(part => { part = part.trim(); if (part.startsWith('.')) return this.classes.has(part.slice(1)); if (part.startsWith('[')) return Object.hasOwn(this.attrs, part.slice(1, -1)); return this.tagName === part.toUpperCase(); }); }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  cloneNode() { const clone = new Node(this.tagName, this.attrs); clone.classes = new Set(this.classes); for (const child of this.children) clone.append(child.cloneNode()); return clone; }
  getBoundingClientRect() { return this.rect ?? { left: 20, top: 80, width: 220, height: 180 }; }
  focus() { this.ownerDocument.activeElement = this; }
  setPointerCapture(id) { this.captured = id; }
  hasPointerCapture(id) { return this.captured === id; }
  releasePointerCapture() { this.captured = null; }
}

function fixture() {
  const doc = new Node(); const win = new Node(); const body = new Node('body'); const board = new Node(); body.append(board);
  const states = [['pending', 'Pendiente'], ['in_progress', 'En curso'], ['done', 'Hecha']];
  const lanes = states.map(([state]) => { const lane = new Node('section', { 'data-state': state }); lane.classList.add('lane'); const destination = new Node('button', { 'data-drop-state': state }); destination.hidden = true; lane.append(destination); board.append(lane); return lane; });
  const tabs = new Node('div'); const tabButtons = states.map(([state]) => { const tab = new Node('button', { 'data-tab-state': state, role: 'tab' }); tabs.append(tab); return tab; }); body.append(tabs);
  const note = new Node('article', { 'data-task-id': '1' }); note.classList.add('note'); const handle = new Node('button', { 'data-drag-task': '1', id: 'state-1' }); note.append(handle); lanes[0].append(note);
  const assignDocument = node => { node.ownerDocument = doc; node.children.forEach(assignDocument); }; assignDocument(body);
  doc.body = body; doc.defaultView = win; doc.activeElement = handle; doc.hit = lanes[1]; doc.elementFromPoint = () => doc.hit;
  let nextFrame = 0; const frames = new Map(); win.innerHeight = 800; win.scrolls = []; win.scrollBy = (...args) => win.scrolls.push(args); win.requestAnimationFrame = fn => { frames.set(++nextFrame, fn); return nextFrame; }; win.cancelAnimationFrame = id => frames.delete(id);
  const tasks = [{ id: 1, title: 'Test task', state: 'pending' }]; let busy = false; const moves = []; const messages = [];
  const controller = attachTaskDrag({ board, tabs, states, getTask: id => tasks.find(task => task.id === id), isBusy: () => busy, moveTask: (...args) => moves.push(args), announce: message => messages.push(message) });
  const pointer = (type, more = {}) => board.emit(type, { target: handle, pointerId: 7, isPrimary: true, button: 0, clientX: 50, clientY: 110, ...more });
  const addNote = (lane, id, top) => { const n = new Node('article', { 'data-task-id': String(id) }); n.classList.add('note'); n.rect = { left: 20, top, width: 220, height: 40 }; const h = new Node('button', { 'data-drag-task': String(id), id: `state-${id}` }); n.append(h); lane.append(n); assignDocument(n); tasks.push({ id, title: `Task ${id}`, state: lane.attrs['data-state'] }); return n; };
  const key = value => doc.emit('keydown', { target: handle, key: value });
  return { addNote, board, tabs, tabButtons, lanes, note, handle, doc, win, tasks, moves, messages, controller, pointer, key, frames, busy: value => { busy = value; } };
}

test('pointer drag follows the pointer, hit-tests the destination, and cleans up after drop', () => {
  const f = fixture(); f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 55 });
  assert.equal(f.doc.body.querySelectorAll('.task-drag-ghost').length, 0);
  f.pointer('pointermove', { clientX: 300 });
  const ghost = f.doc.body.querySelector('.task-drag-ghost'); assert.ok(ghost); assert.match(ghost.style.transform, /translate/); assert.equal(ghost.getAttribute('aria-hidden'), 'true'); assert.equal(ghost.querySelectorAll('[id]').length, 0);
  f.pointer('pointerup', { clientX: 300 }); assert.deepEqual(f.moves, [[1, 'in_progress', 0]]); assert.equal(f.doc.body.querySelector('.task-drag-ghost'), null); assert.equal(f.frames.size, 0); assert.equal(f.handle.captured, null); assert.equal(f.tasks[0].state, 'pending');
});

test('same-column, outside, stale, foreign and busy drops never request a move', () => {
  for (const kind of ['same', 'outside', 'stale', 'foreign', 'busy']) {
    const f = fixture(); f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300 });
    if (kind === 'same') f.doc.hit = f.lanes[0];
    if (kind === 'outside') f.doc.hit = null;
    if (kind === 'stale') f.tasks[0].state = 'done';
    if (kind === 'foreign') { f.doc.hit = new Node('section', { 'data-state': 'done' }); f.doc.hit.classList.add('lane'); }
    if (kind === 'busy') f.busy(true);
    f.pointer('pointerup', { clientX: 300 }); assert.deepEqual(f.moves, [], kind); assert.equal(f.frames.size, 0);
  }
});

test('secondary and non-primary pointers and busy starts are ignored', () => {
  for (const props of [{ button: 2 }, { isPrimary: false }, { pointerId: 9 }]) {
    const f = fixture(); if (props.pointerId) f.busy(true); f.pointer('pointerdown', props); f.pointer('pointermove', { clientX: 300 }); f.pointer('pointerup', { clientX: 300 }); assert.deepEqual(f.moves, []);
  }
});

test('all cancellation routes remove drag state and restore focus without saving', () => {
  for (const route of ['pointercancel', 'lostpointercapture', 'escape', 'blur', 'external']) {
    const f = fixture(); f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300 });
    if (route === 'escape') f.key('Escape'); else if (route === 'blur') f.win.emit('blur'); else if (route === 'external') f.controller.cancel(); else f.pointer(route);
    assert.equal(f.doc.body.querySelector('.task-drag-ghost'), null, route); assert.equal(f.frames.size, 0, route); assert.deepEqual(f.moves, []); assert.equal(f.doc.activeElement, f.handle);
    f.pointer('pointerup', { clientX: 300 }); assert.deepEqual(f.moves, []);
  }
});

test('a compatibility click after pointer cancellation cannot re-pick a task', () => {
  for (const route of ['pointercancel', 'lostpointercapture', 'escape', 'blur', 'external']) {
    const f = fixture(); f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300 });
    if (route === 'escape') f.key('Escape'); else if (route === 'blur') f.win.emit('blur'); else if (route === 'external') f.controller.cancel(); else f.pointer(route);
    f.pointer('pointerup', { clientX: 300 });
    f.board.emit('click', { target: f.handle, detail: 1 });
    assert.equal(f.handle.getAttribute('aria-pressed'), 'false', route);
    assert.equal(f.lanes[1].children[0].hidden, true, route);
    assert.deepEqual(f.moves, [], route);
    f.pointer('pointerdown'); f.pointer('pointerup'); f.board.emit('click', { target: f.handle, detail: 1 });
    assert.equal(f.handle.getAttribute('aria-pressed'), 'true', `${route}: next independent tap still picks`);
  }
});

test('assistive activation remains available after pointer cancellation', () => {
  const f = fixture(); f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300 }); f.key('Escape');
  f.board.emit('click', { target: f.handle, detail: 0 });
  assert.equal(f.handle.getAttribute('aria-pressed'), 'true');
  assert.equal(f.lanes[1].children[0].hidden, false);
});

test('tap and destination buttons provide movement without a drag or dropdown', () => {
  const f = fixture(); f.pointer('pointerdown'); f.pointer('pointerup'); assert.equal(f.lanes[1].children[0].hidden, false);
  f.board.emit('click', { target: f.lanes[2].children[0], detail: 1 }); assert.deepEqual(f.moves, [[1, 'done']]); assert.equal(f.lanes[1].children[0].hidden, true);
});

test('keyboard picks, chooses each state, drops and cancels with live announcements', () => {
  const f = fixture(); f.key(' '); f.key('ArrowRight'); f.key('ArrowRight'); f.key('ArrowLeft'); f.key('Enter'); assert.deepEqual(f.moves, [[1, 'in_progress', 0]]); assert.ok(f.messages.some(message => message.includes('En curso')));
  f.key('Enter'); f.key('ArrowRight'); f.key('ArrowRight'); f.key(' '); assert.deepEqual(f.moves.at(-1), [1, 'done', 0]);
  f.key(' '); f.key('ArrowUp'); f.key('Enter'); assert.equal(f.moves.length, 2, 'same-place keyboard drop is a no-op');
  f.key(' '); f.key('Escape'); assert.equal(f.handle.getAttribute('aria-pressed'), 'false');
});

test('edge auto-scroll stops immediately when the gesture is canceled', () => {
  const f = fixture(); f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300, clientY: 790 }); const frame = [...f.frames.entries()][0]; f.frames.delete(frame[0]); frame[1](); assert.ok(f.win.scrolls.length); f.controller.cancel(); assert.equal(f.frames.size, 0);
});

test('a stale task before the drag threshold cannot create an orphaned ghost or frame', () => {
  const f = fixture(); f.pointer('pointerdown'); f.tasks[0].state = 'done'; f.pointer('pointermove', { clientX: 300 });
  assert.equal(f.doc.body.querySelector('.task-drag-ghost'), null); assert.equal(f.frames.size, 0); assert.equal(f.handle.captured, null); assert.deepEqual(f.moves, []);
});

test('pointer drops compute the destination index from the cards in the destination column', () => {
  for (const [y, index] of [[100, 0], [150, 1], [300, 2]]) {
    const f = fixture(); f.addNote(f.lanes[1], 2, 100); f.addNote(f.lanes[1], 3, 200);
    f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300, clientY: y }); f.pointer('pointerup', { clientX: 300, clientY: y });
    assert.deepEqual(f.moves, [[1, 'in_progress', index]], `y=${y}`);
  }
});

test('dropping inside the same column reorders, ignoring the dragged card, and the same place is a no-op', () => {
  for (const [y, expected] of [[250, [[1, 'pending', 1]]], [400, [[1, 'pending', 2]]], [100, []], [130, []]]) {
    const f = fixture(); f.addNote(f.lanes[0], 4, 200); f.addNote(f.lanes[0], 5, 300); f.doc.hit = f.lanes[0];
    f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300, clientY: y }); f.pointer('pointerup', { clientX: 300, clientY: y });
    assert.deepEqual(f.moves, expected, `y=${y}`);
  }
});

test('the drop position is shown while dragging and cleared afterwards', () => {
  const f = fixture(); const second = f.addNote(f.lanes[1], 2, 100); f.addNote(f.lanes[1], 3, 200);
  f.pointer('pointerdown'); f.pointer('pointermove', { clientX: 300, clientY: 150 });
  assert.ok(f.board.querySelectorAll('.note').filter(node => node.classes.has('drop-before')).length === 1);
  assert.equal(second.classes.has('drop-before'), false);
  f.pointer('pointerup', { clientX: 300, clientY: 150 });
  assert.equal(f.board.querySelectorAll('.note').filter(node => node.classes.has('drop-before')).length, 0);
});

test('keyboard chooses the column with Left/Right and the position with Up/Down, announcing both', () => {
  const f = fixture(); f.addNote(f.lanes[1], 2, 100); f.addNote(f.lanes[1], 3, 200);
  f.key(' '); f.key('ArrowRight');
  assert.ok(f.messages.at(-1).includes('En curso') && f.messages.at(-1).includes('posición 3 de 3'), f.messages.at(-1));
  f.key('ArrowDown'); f.key('ArrowUp'); f.key('ArrowUp'); f.key('ArrowUp'); f.key('ArrowUp');
  assert.ok(f.messages.at(-1).includes('posición 1 de 3'), f.messages.at(-1));
  f.key('ArrowDown'); f.key('Enter'); assert.deepEqual(f.moves, [[1, 'in_progress', 1]]);
});

test('keyboard reorders inside the same column and cancels without moving', () => {
  const f = fixture(); f.addNote(f.lanes[0], 4, 200); f.addNote(f.lanes[0], 5, 300);
  f.key(' '); f.key('ArrowDown'); f.key('ArrowDown'); f.key('ArrowDown'); f.key('Enter'); assert.deepEqual(f.moves, [[1, 'pending', 2]]);
  f.key(' '); f.key('ArrowDown'); f.key('ArrowUp'); f.key('Enter'); assert.equal(f.moves.length, 1, 'back at the original place');
  f.key(' '); f.key('ArrowDown'); f.key('Escape'); assert.equal(f.moves.length, 1);
});

test('the destination button still appends to the end of the column', () => {
  const f = fixture(); f.addNote(f.lanes[1], 2, 100);
  f.pointer('pointerdown'); f.pointer('pointerup'); f.board.emit('click', { target: f.lanes[1].children[0], detail: 1 });
  assert.deepEqual(f.moves, [[1, 'in_progress']]);
});

test('tapping another column tab while a task is picked moves it to the end of that column', () => {
  const f = fixture(); f.addNote(f.lanes[1], 2, 100);
  f.pointer('pointerdown'); f.pointer('pointerup');
  const event = f.tabs.emit('click', { target: f.tabButtons[1], detail: 1 });
  assert.deepEqual(f.moves, [[1, 'in_progress']]);
  assert.equal(event.defaultPrevented, true, 'the tab selection handler must not also run');
  assert.equal(f.handle.getAttribute('aria-pressed'), 'false');
  assert.equal(f.board.classes.has('has-picked-task'), false);
});

test('tapping a tab with nothing picked, or the tab of the picked task column, does not move or consume the click', () => {
  const f = fixture(); const idle = f.tabs.emit('click', { target: f.tabButtons[2], detail: 1 });
  assert.deepEqual(f.moves, []); assert.equal(idle.defaultPrevented, undefined);
  f.pointer('pointerdown'); f.pointer('pointerup');
  const own = f.tabs.emit('click', { target: f.tabButtons[0], detail: 1 });
  assert.deepEqual(f.moves, []); assert.equal(own.defaultPrevented, undefined);
  assert.equal(f.handle.getAttribute('aria-pressed'), 'true', 'the pick survives');
});

test('picking is announced with the tab alternative', () => {
  const f = fixture(); f.key(' ');
  assert.match(f.messages.at(-1), /pestaña/);
});

test('dragging a card onto a tab highlights it and drops at the end of that column', () => {
  const f = fixture(); f.addNote(f.lanes[2], 2, 100);
  f.pointer('pointerdown'); f.doc.hit = f.tabButtons[2]; f.pointer('pointermove', { clientX: 300, clientY: 20 });
  assert.equal(f.tabButtons[2].classes.has('is-drop-target'), true); assert.equal(f.tabButtons[1].classes.has('is-drop-target'), false);
  f.pointer('pointerup', { clientX: 300, clientY: 20 });
  assert.deepEqual(f.moves, [[1, 'done']]);
  assert.equal(f.tabButtons[2].classes.has('is-drop-target'), false); assert.equal(f.doc.body.querySelector('.task-drag-ghost'), null); assert.equal(f.frames.size, 0);
});

test('dropping on the own tab, or on a tab while busy or stale, never requests a move', () => {
  for (const kind of ['own', 'busy', 'stale']) {
    const f = fixture(); f.pointer('pointerdown'); f.doc.hit = f.tabButtons[kind === 'own' ? 0 : 1]; f.pointer('pointermove', { clientX: 300, clientY: 20 });
    if (kind === 'busy') f.busy(true); if (kind === 'stale') f.tasks[0].state = 'done';
    f.pointer('pointerup', { clientX: 300, clientY: 20 }); assert.deepEqual(f.moves, [], kind);
  }
});

test('destroy detaches the tab listeners', () => {
  const f = fixture(); f.pointer('pointerdown'); f.pointer('pointerup'); f.controller.destroy();
  f.tabs.emit('click', { target: f.tabButtons[1], detail: 1 }); assert.deepEqual(f.moves, []);
});
