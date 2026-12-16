import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import * as detail from '../public/task-detail.js';
import { shouldNotify } from '../public/live.js';
// board.js and calendar.js run unbundled in these harnesses, so filter-bar.js is evaluated beside them with their own `element`.
const filterBar = readFileSync(new URL('../public/filter-bar.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');

const source = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const html = source('index.html');
const board = source('board.js');
const android = 'Mozilla/5.0 (Linux; Android 14) Chrome Mobile Safari';
const desktop = 'Mozilla/5.0 (Windows NT 10.0)';

test('calendar notices require explicit recipient eligibility, not just a refresh', () => {
  const event = { scope: 'calendar', action: 'calendar_changed', actor: 'other' };
  for (const noticeForMe of [undefined, false, 'true', true]) {
    assert.equal(shouldNotify({ ...event, noticeForMe }, 'me'), noticeForMe === true);
  }
  assert.equal(shouldNotify({ ...event, noticeForMe: true }, 'other'), false);
  assert.equal(shouldNotify({ action: 'resource_added', actor: 'other' }, 'me'), true);
});

test('push and click only on phones; route an open panel without accepting foreign URLs', async () => {
  for (const [userAgent, phone] of [[desktop, false], ['', false], ['iPad Mobile', false], ['Android 14 Safari', false], [android, true], ['iPhone', true], ['iPod', true]]) {
    const listeners = {}, seen = [], opened = [];
    const client = { url: 'https://panel.test/', focus() {}, navigate: path => opened.push(path) };
    const self = { navigator: { userAgent }, location: { origin: 'https://panel.test' },
      addEventListener: (key, fn) => { listeners[key] = fn; },
      registration: { showNotification: (_, options) => seen.push(options.data.url) },
      clients: { matchAll: async () => [client], openWindow: path => opened.push(path) } };
    runInNewContext(source('sw.js'), { self, URL });
    let pending;
    const waitUntil = promise => { pending = promise; };
    for (const url of ['/#tasks', '/#calendar', '/\t/evil.test', '//evil.test']) {
      listeners.push({ data: { json: () => ({ url }) }, waitUntil });
      await pending;
      listeners.notificationclick({ notification: { close() {}, data: { url } }, waitUntil });
      await pending;
    }
    assert.deepEqual(seen, phone ? ['/#tasks', '/#calendar', '/', '/'] : [], userAgent);
    assert.deepEqual(opened, phone ? ['/#tasks', '/#calendar'] : [], userAgent);
  }
});

// Exercise real panel listeners with synthetic browser controls, credentials and subscriptions.
class Control {
  value = ''; dataset = {}; options = []; events = {};
  elements = { namedItem: () => new Control() };
  append(...items) { this.options.push(...items); }
  replaceChildren(...items) { this.options = items; }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(key, fn) { this.events[key] = fn; }
  querySelector() { return new Control(); }
  querySelectorAll() { return []; }
}
async function panel(userAgent) {
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, new Control()]));
  nodes.team.hidden = true;
  nodes['filter-label'].append(new Control());
  const calls = [];
  let login;
  const subscription = { endpoint: 'synthetic', toJSON() { return { endpoint: this.endpoint, keys: { auth: 'a', p256dh: 'b' } }; } };
  const registration = { pushManager: { getSubscription: async () => subscription } };
  const Notification = { permission: 'granted', requestPermission() { calls.push('permission'); return 'granted'; } };
  const window = Object.assign(new Control(), { location: { hash: '#calendar' }, Notification, PushManager: {}, matchMedia: () => new Control() });
  const context = { ...detail, element: () => new Control(), window, Notification,
    navigator: { userAgent, serviceWorker: { getRegistration: async () => registration, register: async () => registration } },
    document: { getElementById: id => nodes[id], querySelectorAll: () => [], head: { append: script => script.events.load() } },
    google: { accounts: { id: { initialize: options => { login = options.callback; }, renderButton() {} } } },
    attachTaskDrag: () => ({ cancel() {} }), createLiveConnection: () => ({ start() {} }),
    createCalendar: () => ({ refresh: () => calls.push('calendar') }),
    async fetch(path, { method, body } = {}) {
      if (body) calls.push([path, method, JSON.parse(body)]);
      return { ok: true, json: async () => body ? JSON.parse(body) : { tasks: [], members: [], resources: [], categories: [], favorites: [],
        publicKey: 'key', types: { directory: true }, alerts: { eventMinutes: 30, taskMinutes: 60, calendar: true } } };
    } };
  await runInNewContext(`(async () => {${filterBar}
${board.replace(/^import .*$/gm, '')}})()`, context);
  assert.deepEqual(calls, []);
  login({ credential: 'synthetic' });
  await setImmediate();
  return { nodes, calls, window };
}

test('destinations wait for login and handle hash changes', async () => {
  const { nodes, calls, window } = await panel(desktop);
  assert.deepEqual(calls, ['calendar']);
  window.location.hash = '#tasks';
  window.events.hashchange();
  assert.equal(nodes['task-view'].hidden, false);
  assert.equal(nodes['calendar-view'].hidden, true);
});

test('desktop can set independent reminders alongside existing switches but cannot activate', async () => {
  const { nodes, calls } = await panel(desktop);
  nodes['show-settings'].events.click();
  await setImmediate();
  assert.equal(nodes['device-enable'].hidden, true);
  await nodes['device-enable'].events.click();
  assert.ok(!calls.includes('permission'));
  const task = nodes['notify-taskMinutes'];
  assert.deepEqual(task.options.map(item => +item.value), [0, 5, 10, 15, 30, 60, 120, 1440]);
  assert.equal(+task.value, 60);
  task.value = '0';
  await nodes['notify-form'].events.change({ target: task });
  const [path, method, body] = calls.at(-1);
  assert.deepEqual([path, method], ['/api/settings/notifications', 'PUT']);
  assert.equal(Object.keys(body.types).length, 9);
  assert.equal(body.types.directory, true);
  assert.deepEqual(body.alerts, { calendar: true, taskMinutes: 0, eventMinutes: 30 });
});

test('a phone with a legacy subscription must explicitly confirm before POST', async () => {
  const { nodes, calls } = await panel(android);
  nodes['show-settings'].events.click();
  await setImmediate();
  assert.ok(!calls.includes('permission') && !calls.some(Array.isArray));
  assert.equal(nodes['device-enable'].hidden, false);
  await nodes['device-enable'].events.click();
  assert.deepEqual(calls.at(-1), ['/api/push/subscriptions', 'POST', { endpoint: 'synthetic', keys: { auth: 'a', p256dh: 'b' }, mobile: true }]);
  assert.match(nodes['device-status'].textContent, /Activadas/);
});

test('task time is optional, labelled and part of editing, dirty checks and submission', async () => {
  const { nodes: { entry } } = await panel(desktop);
  const due = { name: 'due', value: '2030-01-01' };
  const dueTime = { value: '12:30' };
  entry.elements.namedItem = name => ({ due, dueTime })[name];
  entry.events.input({ target: due });
  assert.deepEqual(dueTime, { value: '12:30', disabled: false });
  due.value = '';
  entry.events.input({ target: due });
  assert.deepEqual(dueTime, { value: '', disabled: true });
  assert.ok(html.includes('type="time" name="dueTime"') && html.includes('23:59') && html.includes('Europe/Madrid'));
  assert.equal(detail.fieldNames.dueTime, 'hora límite');
  assert.equal(board.split("data.get('dueTime')").length - 1, 2);
  assert.ok(board.includes("dueTime: data.get('due') && data.get('dueTime') || null"));
});
