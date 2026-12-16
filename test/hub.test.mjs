import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import * as dates from '../public/calendar-dates.js';
import { describeChange, shouldNotify } from '../public/live.js';
import * as detail from '../public/task-detail.js';
// board.js and calendar.js run unbundled in these harnesses, so filter-bar.js is evaluated beside them with their own `element`.
const filterBar = readFileSync(new URL('../public/filter-bar.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const board = readFileSync(new URL('../public/board.js', import.meta.url), 'utf8');
const calendar = readFileSync(new URL('../public/calendar.js', import.meta.url), 'utf8');
const drive = { id: 1, category: 'drive', name: 'Vídeos', description: 'Equipo', url: 'https://example.org/', archived: false };
const contact = { id: 2, category: 'contact', name: 'Coach', description: 'Por chat', url: null, archived: false };

// Run the board's event handlers with a synthetic browser, session and HTTP responses.
class Node {
  children = [];
  dataset = {};
  value = '';
  events = {};
  classList = { remove() {} };
  constructor(tag, text = '') { this.tag = tag; this.textContent = text; }
  contains(node) { return this.all().includes(node); }
  removeAttribute(key) { delete this[key]; }
  get options() { return this.children; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(key, handler) { this.events[key] = handler; }
  async fire(key) { this.events[key]({ preventDefault() {} }); await setImmediate(); }
  querySelector() { return new Node(); }
  querySelectorAll() { return []; }
  reset() {}
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  all() { return [this, ...this.children.flatMap(child => child.all())]; }
}

async function hub(members = []) {
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, Object.assign(new Node(), { id })]));
  nodes['filter-label'].append(new Node('option'));
  const category = new Node('select');
  for (const [select, key] of [[category, 'name="category"'], [nodes['resource-filter'], 'id="resource-filter"']]) {
    const options = html.split(key)[1].split('</select>')[0];
    for (const [, value] of options.matchAll(/option value="([^"]*)"/g)) select.append(Object.assign(new Node('option'), { value }));
  }
  nodes['resource-form'].elements = { namedItem: key => key === 'category' ? category : new Node() };
  const data = { resources: [drive, contact], categories: [], favorites: [] };
  const calls = [];
  let login, live;
  const timers = new Map();
  const headers = [];
  const context = {
    ...detail, ...dates, describeChange, shouldNotify, element: (tag, text) => new Node(tag, text),
    setTimeout(fn, delay) { timers.set(delay, fn); return delay; }, URL,
    clearTimeout(delay) { timers.delete(delay); },
    document: { getElementById: id => nodes[id], createElementNS: (_ns, tag) => new Node(tag), querySelectorAll: () => [], head: { append: script => script.events.load() } },
    window: { matchMedia: () => new Node() }, navigator: {},
    google: { accounts: { id: { initialize: options => { login = options.callback; }, renderButton() {} } } },
    attachTaskDrag: () => ({ cancel() {}, active: () => false }),
    createLiveConnection: options => ({ start() { live = options; }, stop() { live = null; } }),
    FormData: class { constructor(form) { return Object.entries(form.fields); } },
    async fetch(path, { method, body, headers: auth } = {}) {
      if (path === '/api/calendar') headers.push(auth);
      if (method) calls.push([method, path, body && JSON.parse(body)]);
      return { ok: true, json: async () => (method ?? 'GET') !== 'GET' ? {} : { ...structuredClone(data), tasks: [], members, events: data.events ?? [] } };
    },
  };
  context.createCalendar = runInNewContext(`(() => {
    ${filterBar}
    ${calendar.replace(/^import .*$/gm, '').replace('export function', 'function')}
    return createCalendar;
  })()`, context);
  await runInNewContext(`(async () => {${filterBar}
${board.replace(/^import .*$/gm, '')}})()`, context);
  login({ credential: 'synthetic' });
  await setImmediate();
  const list = id => nodes[id].all().map(node => node.textContent).filter(Boolean);
  const click = label => {
    const button = nodes.resources.all().find(node => node.tag === 'button' && node.textContent === label);
    assert.ok(button, `Missing ${label} button`);
    return button.fire('click');
  };
  return { nodes, category, data, calls, list, click, headers, live, timers };
}

test('calendar loads on demand, follows live changes and reconnects, and clears on logout', async () => {
  const email = 'player@example.org';
  const { nodes, data, list, headers, live, timers } = await hub([{ email, name: 'Leo' }]);
  // Inicio loads the upcoming events once at sign-in; the full calendar still loads on demand.
  assert.equal(headers.length, 1);
  assert.equal(nodes['home-events-status'].textContent, 'No hay eventos próximos.');
  assert.deepEqual(nodes['calendar-view'].children, []);
  const root = nodes['calendar-view'];
  const checkView = active => {
    for (const section of ['home', 'task', 'calendar', 'directory', 'settings']) {
      assert.equal(nodes[section + '-view'].hidden, section !== active);
      assert.equal(nodes['show-' + (section === 'task' ? 'tasks' : section)]['aria-pressed'], String(section === active));
    }
  };
  await nodes['show-calendar'].fire('click');
  checkView('calendar');
  assert.equal(headers[0].Authorization, 'Bearer synthetic');
  const press = label => root.all().find(n => n.tag === 'button' && n.textContent === label).fire('click');
  await press('Semana');
  await press('Agenda de próximos eventos');
  assert.ok(list(root.id).includes('No hay próximos eventos.'));
  await press('Nuevo evento');
  const dialog = root.all().find(n => n.tag === 'dialog');
  assert.ok(dialog.all().some(n => n.textContent === 'Leo'));
  assert.equal(dialog.all().filter(n => n.tag === 'select').length, 1); // Category only.
  assert.ok(!dialog.all().some(n => n.type === 'date'));
  const draft = dialog.all().find(n => n.type === 'text');
  draft.value = 'Draft';
  data.events = [{ id: 1, title: 'Review', type: 'Reuniones', participants: [email],
    start: '2099-01-01T10:00:00.000Z', end: '2099-01-01T11:00:00.000Z' }];
  live.onEvent('change', { scope: 'calendar', action: 'calendar_changed', actor: email }, {});
  await timers.get(300)();
  await setImmediate(); // Calendar fetches finish independently of the task refresh queue.
  assert.equal(headers.length, 4);
  assert.ok(list(root.id).includes('Participantes: Leo'));
  assert.ok(list('home-events').includes('Review'));
  assert.equal(nodes['home-events-status'].textContent, '');
  assert.ok(list(root.id).includes('Añadir a mi Google Calendar'));
  data.events = [];
  live.onEvent('ready', {}, { reconnected: true });
  await timers.get(300)();
  await setImmediate();
  assert.equal(headers.length, 6);
  assert.ok(!list(root.id).includes('Review'));
  assert.ok(!list('home-events').includes('Review'));
  assert.equal(dialog.open, true);
  assert.ok(dialog.all().includes(draft));
  assert.equal(draft.value, 'Draft');
  await press('Cancelar');
  await nodes['show-tasks'].fire('click');
  checkView('task');
  await nodes['show-calendar'].fire('click');
  assert.equal(headers.length, 7);
  data.events = [{ id: 2, title: 'Final', type: 'Partidos y torneos', participants: [],
    start: '2099-02-01T18:00:00.000Z', end: '2099-02-01T20:00:00.000Z' }];
  live.onEvent('change', { scope: 'calendar', action: 'calendar_changed', actor: email }, {});
  await timers.get(300)();
  await setImmediate();
  assert.ok(list('home-events').includes('Final'));
  await nodes['signout-mobile'].fire('click');
  assert.deepEqual(nodes['home-events'].children, []);
  assert.equal(nodes['home-events-status'].textContent, '');
  checkView('home');
  assert.deepEqual(root.children, []);
});

const calendarControl = (root, label) => {
  const node = root.all().find(n => n.textContent === label && ['button', 'label'].includes(n.tag));
  assert.ok(node, 'Missing ' + label);
  return node.tag === 'button' ? node : node.children[0];
};

test('editor category follows selection and saving posts one local interval', async () => {
  const { nodes, calls } = await hub();
  await nodes['show-calendar'].fire('click');
  const root = nodes['calendar-view'];
  await calendarControl(root, 'Nuevo evento').fire('click');
  const form = root.all().find(n => n.tag === 'form');
  const control = label => calendarControl(form, label);
  control('Título').value = 'Serie';
  const type = control('Categoría');
  assert.equal(form.dataset.category, 'Entrenamientos y scrims');
  type.value = 'Contenido y redes';
  await type.fire('change');
  assert.equal(form.dataset.category, type.value);
  control('Inicio').value = '2030-01-01T19:00';
  control('Fin').value = '2030-01-01T20:00';
  form.elements = form.all();
  form.onsubmit({ preventDefault() {} });
  await setImmediate();
  assert.deepEqual(calls.filter(([method]) => method === 'POST'), [['POST', '/api/calendar', {
    title: 'Serie', type: type.value, participants: [],
    occurrences: [{
      start: new Date('2030-01-01T19:00').toISOString(),
      end: new Date('2030-01-01T20:00').toISOString(),
    }],
  }]]);
});

test('combined calendar filters drive local day counts, markers and cards across views and live updates', async () => {
  const me = 'a@example.org', other = 'b@example.org';
  const { nodes, data, live, timers } = await hub([{ email: me, name: 'Ana' }, { email: other, name: 'Bea' }]);
  live.onEvent('ready', { me }, {});
  const day = dates.localInput(new Date()).slice(0, 10);
  const start = new Date(day + 'T00:15');
  const shifted = delta => new Date(start.getFullYear(), start.getMonth(), start.getDate() + delta, 0, 15).toISOString();
  const base = { type: 'Reuniones', participants: [me, other], start: shifted(0), end: shifted(2) };
  data.events = [{}, { type: 'Otros eventos' }, { participants: [me] }, { participants: [other] },
    { start: shifted(-1) }, { start: shifted(1) }, { title: 'Otro' }]
    .map((changes, id) => ({ ...base, id, title: 'Plan ' + id, ...changes }));
  await nodes['show-calendar'].fire('click');
  const root = nodes['calendar-view'];
  const control = label => calendarControl(root, label);
  const cards = () => root.all().filter(n => n.tag === 'h4').map(n => n.textContent);
  const cell = () => root.all().find(n => n.dataset.day === day);
  const edit = async (label, value) => {
    control(label).value = value;
    await control(label).fire('input');
  };
  assert.match(cell()['aria-label'], /5 eventos.*Reuniones.*Otros eventos/);
  await edit('Buscar por título', ' pLaN ');
  await control('Reuniones').fire('click');
  assert.ok(control('Participante').options.some(n => n.textContent === 'Bea' && n.value === other));
  await edit('Participante', other);
  control('Solo mis eventos').checked = true;
  await control('Solo mis eventos').fire('input');
  await edit('Desde', day);
  await edit('Hasta', day);
  assert.match(cell()['aria-label'], /1 evento.*Reuniones/);
  assert.deepEqual(cell().all().filter(n => n.dataset.category).map(n => n.dataset.category), ['Reuniones']);
  assert.deepEqual(cards(), ['Plan 0']);
  await control('Semana').fire('click');
  assert.deepEqual(cards(), ['Plan 0']);
  for (const tag of ['h3', 'article']) assert.ok(root.all().some(n => n.tag === tag && n.all().some(c => c.dataset.category === 'Reuniones')));
  await control('Agenda de próximos eventos').fire('click');
  assert.deepEqual(cards(), ['Plan 0']);
  data.events[0].title = 'Cambio';
  live.onEvent('change', { scope: 'calendar', action: 'calendar_changed', actor: me }, {});
  await timers.get(300)();
  await setImmediate();
  assert.deepEqual(cards(), []);
  assert.equal(control('Participante').value, other);
  await control('Limpiar').fire('click');
  assert.equal(cards().length, 7);
  await edit('Buscar por título', 'privado');
  await nodes.signout.fire('click');
  await nodes['show-calendar'].fire('click');
  assert.equal(control('Buscar por título').value, '');
});

test('directory keeps Drive shortcuts, contact search and legacy categories; custom categories reach both selects', async () => {
  const { calls, list, nodes, data, category } = await hub();
  assert.deepEqual(list('home-links').slice(0, 2), ['Vídeos', 'Enlace · example.org']);
  await nodes['home-contacts'].fire('click');
  nodes['resource-search'].value = 'CHAT';
  await nodes['resource-search'].fire('input');
  assert.ok(list('resources').includes('Coach'));
  assert.ok(!list('resources').includes('Vídeos'));
  assert.equal(calls.at(-1)[1], '/api/directory');
  data.categories.push('Análisis');
  nodes['category-name'].value = 'Análisis';
  await nodes['category-form'].fire('submit');
  assert.deepEqual(calls.slice(-2), [['POST', '/api/directory/categories', { name: 'Análisis' }], ['GET', '/api/directory', undefined]]);
  for (const select of [category, nodes['resource-filter']]) assert.deepEqual(select.options.map(o => o.value).filter(Boolean), ['drive', 'contact', 'social', 'Análisis']);
  const fields = { category: 'Análisis', name: 'Plan', description: 'Equipo', url: '' };
  nodes['resource-form'].fields = fields;
  const count = calls.length;
  await nodes['resource-form'].fire('submit');
  assert.equal(calls.length, count);
  fields.url = drive.url;
  await nodes['resource-form'].fire('submit');
  assert.deepEqual(calls.slice(-2), [['POST', '/api/resources', fields], ['GET', '/api/directory', undefined]]);
});

test('editing a contact still accepts a blank URL and preserves category and search filters', async () => {
  const { calls, nodes, category, click } = await hub();
  await nodes['home-contacts'].fire('click');
  nodes['resource-search'].value = 'Coach';
  await click('Editar');
  assert.equal(category.value, 'contact');
  const fields = { name: 'Coach', category: 'contact', description: 'Por chat', url: '' };
  nodes['resource-form'].fields = fields;
  await nodes['resource-form'].fire('submit');
  assert.deepEqual(calls.slice(-2), [['PUT', '/api/resources/2', { ...fields, url: null }], ['GET', '/api/directory', undefined]]);
  assert.equal(nodes['resource-editor'].open, false);
  assert.equal(nodes['resource-filter'].value, 'contact');
  assert.equal(nodes['resource-search'].value, 'Coach');
});

test('favorite toggles reload personal Home shortcuts and sign-out clears them', async () => {
  const { calls, list, nodes, data, click } = await hub();
  data.favorites = [1];
  await click('Favorito');
  assert.deepEqual(calls.slice(-2), [['PUT', '/api/resources/1/favorite', { favorite: true }], ['GET', '/api/directory', undefined]]);
  assert.deepEqual(list('home-favorites'), ['Vídeos', 'Equipo']);
  nodes['resource-view'].value = 'favorites';
  await nodes['resource-view'].fire('change');
  assert.ok(!list('resources').includes('Coach'));
  data.favorites = [];
  await click('Favorito');
  assert.deepEqual(calls.at(-2), ['PUT', '/api/resources/1/favorite', { favorite: false }]);
  assert.deepEqual(list('home-favorites'), []);
  data.favorites = [2];
  await nodes['refresh-directory'].fire('click');
  assert.ok(list('home-favorites').includes('Coach'));
  await nodes.signout.fire('click');
  assert.deepEqual(list('home-favorites'), []);
  assert.deepEqual(list('resources'), []);
});

test('archive hides Drive links and favorites until restored from Archivados', async () => {
  const { calls, list, nodes, data, click } = await hub();
  data.favorites = [1];
  data.resources[0] = { ...drive, archived: true };
  await click('Archivar');
  assert.deepEqual(calls.slice(-2), [['PUT', '/api/resources/1/archive', { archived: true }], ['GET', '/api/directory', undefined]]);
  for (const id of ['resources', 'home-links', 'home-favorites']) assert.ok(!list(id).includes('Vídeos'));
  await nodes['toggle-archived-resources'].fire('click');
  assert.ok(!list('resources').includes('Coach'));
  data.resources[0] = drive;
  await click('Restaurar');
  assert.deepEqual(calls.slice(-2), [['PUT', '/api/resources/1/archive', { archived: false }], ['GET', '/api/directory', undefined]]);
  assert.deepEqual(list('home-favorites'), ['Vídeos', 'Equipo']);
  assert.deepEqual(list('home-links').slice(0, 2), ['Vídeos', 'Enlace · example.org']);
});

test('directory archived toggle shows only archived resources, keeps category/search filters and resets', async () => {
  const { list, nodes, data } = await hub();
  const toggle = nodes['toggle-archived-resources'];
  const archivedDrive = { ...drive, id: 3, name: 'Viejo drive', archived: true };
  const archivedContact = { ...contact, id: 4, name: 'Ex coach', archived: true };
  data.resources.push(archivedDrive, archivedContact);
  const chips = () => nodes['directory-chips'].children.map(n => n.textContent);
  await nodes['show-directory'].fire('click');
  assert.equal(toggle.textContent, 'Ver archivados');
  assert.equal(toggle['aria-pressed'], 'false');
  await toggle.fire('click');
  assert.equal(toggle.textContent, 'Volver al directorio');
  assert.equal(toggle['aria-pressed'], 'true');
  assert.equal(nodes['resource-view'].disabled, true);
  assert.ok(!chips().some(text => text.includes('Mostrar')));
  assert.ok(list('resources').includes('Viejo drive') && list('resources').includes('Ex coach'));
  assert.ok(!list('resources').includes('Vídeos') && !list('resources').includes('Coach'));
  nodes['resource-filter'].value = 'contact';
  await nodes['resource-filter'].fire('change');
  assert.ok(list('resources').includes('Ex coach') && !list('resources').includes('Viejo drive'));
  nodes['resource-search'].value = 'zzz';
  await nodes['resource-search'].fire('input');
  nodes['resource-filter'].value = '';
  nodes['resource-search'].value = '';
  data.resources.splice(2);
  await nodes['refresh-directory'].fire('click');
  assert.equal(nodes['directory-status'].textContent, 'No hay recursos archivados.');
  await toggle.fire('click');
  assert.equal(toggle.textContent, 'Ver archivados');
  assert.equal(toggle['aria-pressed'], 'false');
  assert.equal(nodes['resource-view'].disabled, false);
  assert.ok(list('resources').includes('Vídeos') && !list('resources').includes('Viejo drive'));
  // openDirectory from Inicio and sign-out both return to the active list.
  data.resources.push(archivedDrive);
  await toggle.fire('click');
  await nodes['home-drive'].fire('click');
  assert.equal(toggle['aria-pressed'], 'false');
  assert.ok(list('resources').includes('Vídeos') && !list('resources').includes('Viejo drive'));
  await toggle.fire('click');
  await nodes.signout.fire('click');
  assert.equal(toggle.textContent, 'Ver archivados');
  assert.equal(toggle['aria-pressed'], 'false');
  assert.equal(nodes['resource-view'].disabled, false);
});

test('calendar filters show as chips: a chip clears only its filter, Limpiar clears all, hidden when none', async () => {
  const me = 'a@example.org';
  const { nodes } = await hub([{ email: me, name: 'Ana' }]);
  await nodes['show-calendar'].fire('click');
  const root = nodes['calendar-view'];
  const control = label => calendarControl(root, label);
  const bar = root.all().find(n => n.className === 'cal-filters filter-bar' || n.role === 'search');
  const group = root.all().find(n => n.role === 'group' && n['aria-label'] === 'Filtros activos');
  const chips = () => group.children.map(n => n.textContent);
  const toggle = root.all().find(n => n.tag === 'button' && n.textContent.startsWith('Filtros'));
  assert.ok(bar && group && toggle);
  assert.equal(toggle['aria-expanded'], 'false');
  assert.ok(toggle['aria-controls']);
  assert.equal(group.hidden, true);
  assert.deepEqual(chips(), []);
  control('Buscar por título').value = 'plan';
  await control('Buscar por título').fire('input');
  await control('Reuniones').fire('click');
  control('Solo mis eventos').checked = true;
  await control('Solo mis eventos').fire('input');
  control('Desde').value = '2030-10-12';
  await control('Desde').fire('input');
  assert.deepEqual(chips(), ['× Búsqueda: «plan»', '× Categoría: Reuniones', '× Solo mis eventos', `× Desde ${new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date('2030-10-12'))}`, 'Limpiar']);
  assert.equal(toggle.textContent, 'Filtros · 3');
  assert.equal(group.hidden, false);
  await group.children[1].fire('click');
  assert.deepEqual(chips().slice(0, 2), ['× Búsqueda: «plan»', '× Solo mis eventos']);
  assert.equal(control('Reuniones')['aria-pressed'], 'false');
  assert.equal(control('Buscar por título').value, 'plan');
  assert.equal(control('Solo mis eventos').checked, true);
  assert.equal(control('Desde').value, '2030-10-12');
  assert.equal(toggle.textContent, 'Filtros · 2');
  await group.children.at(-1).fire('click');
  assert.deepEqual(chips(), []);
  assert.equal(group.hidden, true);
  assert.equal(toggle.textContent, 'Filtros');
  assert.equal(control('Buscar por título').value, '');
  assert.equal(control('Solo mis eventos').checked, false);
  assert.equal(control('Desde').value, '');
});
