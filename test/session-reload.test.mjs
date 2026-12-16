import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import * as detail from '../public/task-detail.js';
// board.js and calendar.js run unbundled in these harnesses, so filter-bar.js is evaluated beside them with their own `element`.
const filterBar = readFileSync(new URL('../public/filter-bar.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const board = readFileSync(new URL('../public/board.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '');
const handle = `nx5_${'a'.repeat(32)}`;
const googleToken = 'synthetic-id';
const response = (status, data) => ({ status, ok: status < 400, json: async () => data });
const tasks = () => response(200, { tasks: [] });

class Node {
  children = [];
  dataset = {};
  events = {};
  classList = { remove() {} };
  value = '';
  get options() { return this.children; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(name, fn) { this.events[name] = fn; }
  querySelector() { return new Node(); }
  querySelectorAll() { return []; }
  setAttribute() {}
  removeAttribute() {}
  reset() {}
}

function tab() {
  const values = new Map();
  const writes = [];
  const sessionStorage = {
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { writes.push(value); values.set(key, value); },
    removeItem: key => values.delete(key),
  };
  async function load({ verify = tasks, exchange = 201, blocked = false } = {}) {
    const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, new Node()]));
    nodes.team.hidden = true;
    nodes['filter-label'].append(new Node());
    nodes['resource-form'].elements = { namedItem: () => new Node() };
    const page = { nodes, requests: [], scripts: 0 };
    const google = { accounts: { id: {
      initialize({ callback }) { page.login = () => callback({ credential: googleToken }); },
      renderButton() {}, disableAutoSelect() {},
    } } };
    const window = { matchMedia: () => new Node(), PushManager: {}, Notification: {},
      get sessionStorage() { if (blocked) throw Error('disabled'); return sessionStorage; } };
    const context = {
      ...detail, element: () => new Node(), window, google, clearTimeout, setTimeout,
      navigator: { serviceWorker: { getRegistration: async () => ({ pushManager: {
        getSubscription: async () => ({ endpoint: 'synthetic', unsubscribe() {} }),
      } }) } },
      document: { getElementById: id => nodes[id], querySelectorAll: () => [], head: {
        append(script) { page.scripts++; window.google = google; script.events.load(); },
      } },
      createCalendar: () => ({ reset() {} }), attachTaskDrag: () => ({ cancel() {} }),
      createLiveConnection: live => ({ start() { page.live = live; }, stop() { page.live = null; } }),
      async fetch(path, { method = 'GET', headers = {} } = {}) {
        page.requests.push([method, path, headers.Authorization, headers['X-NX5-Session']]);
        if (path === '/api/session') return response(method === 'POST' ? exchange : 204, { handle });
        if (path === '/api/tasks') return verify(headers.Authorization);
        return response(200, { clientId: 'test', members: [], resources: [], categories: [], favorites: [] });
      },
    };
    page.ready = runInNewContext(`(async () => {${filterBar}
${board}})()`, context);
    await setImmediate();
    return page;
  }
  return { load, writes, values };
}

async function enter(browser, options) {
  const page = await browser.load(options);
  page.login();
  await setImmediate();
  assert.equal(page.nodes.team.hidden, false);
  return page;
}

test('reload verifies the handle before rendering without GIS; logout clears immediately then revokes after push', async () => {
  const browser = tab();
  const first = await enter(browser);
  assert.deepEqual(first.requests[1], ['POST', '/api/session', `Bearer ${googleToken}`, '1']);
  assert.deepEqual(browser.writes, [handle]);
  let finish;
  const page = await browser.load({ verify: () => new Promise(resolve => { finish = resolve; }) });
  assert.deepEqual(page.requests, [['GET', '/api/tasks', `Bearer ${handle}`, undefined]]);
  assert.equal(page.nodes.team.hidden, true);
  finish(tasks());
  await page.ready;
  await setImmediate();
  assert.equal(page.nodes.team.hidden, false);
  assert.equal(page.scripts, 0);
  assert.equal(page.live.getToken(), handle);
  assert.deepEqual(page.requests.slice(1).map(r => r.slice(1, 3)), [['/api/members', `Bearer ${handle}`], ['/api/directory', `Bearer ${handle}`], ['/api/calendar', `Bearer ${handle}`]]);
  page.nodes.signout.events.click();
  assert.equal(browser.values.size, 0);
  assert.equal(page.nodes.team.hidden, true);
  await setImmediate();
  assert.deepEqual(page.requests.filter(r => r[0] === 'DELETE'), [
    ['DELETE', '/api/push/subscriptions', `Bearer ${handle}`, undefined], ['DELETE', '/api/session', `Bearer ${handle}`, '1'],
  ]);
  assert.ok(page.login);
  assert.ok((await browser.load()).login);
});

test('late login and live callbacks cannot change a newer session', async () => {
  const browser = tab();
  const page = await enter(browser);
  const oldLogin = page.login;
  const oldLive = page.live;
  page.nodes['signout-mobile'].events.click();
  await setImmediate();
  oldLogin();
  await setImmediate();
  assert.equal(page.nodes.team.hidden, true);
  page.login();
  await setImmediate();
  oldLive.onExpired();
  assert.equal(page.nodes.team.hidden, false);
  assert.deepEqual([...browser.values.values()], [handle]);
});

test('temporary offline reload retains handle; expired reload and live expiry return to login', async () => {
  const browser = tab();
  await enter(browser);
  const offline = await browser.load({ verify() { throw Error('offline'); } });
  assert.equal(offline.nodes.team.hidden, true);
  assert.deepEqual([...browser.values.values()], [handle]);
  const expired = await browser.load({ verify: () => response(401) });
  assert.equal(expired.nodes.team.hidden, true);
  assert.equal(browser.values.size, 0);
  assert.ok(expired.login);
  await enter(browser);
  const restored = await browser.load();
  restored.live.onExpired();
  assert.equal(browser.values.size, 0);
  assert.equal(restored.nodes.team.hidden, true);
  await setImmediate();
  assert.ok(restored.login);
});

for (const options of [{ blocked: true }, { exchange: 403 }, { verify: auth => auth === `Bearer ${handle}` ? response(401) : tasks() }]) {
  test(`direct verified login when ${Object.keys(options)[0]} prevents restoration`, async () => {
    const browser = tab();
    const page = await enter(browser, options);
    assert.equal(page.live.getToken(), googleToken);
    assert.equal(browser.values.size, 0);
    assert.equal(page.requests.filter(r => r[0] === 'POST').length, options.blocked ? 0 : 1);
    assert.equal(page.requests.filter(r => r[1] === '/api/tasks' && r[2] === `Bearer ${googleToken}`).length, 1);
  });
}
