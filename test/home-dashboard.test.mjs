import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import * as detail from '../public/task-detail.js';
import { describeChange, shouldNotify } from '../public/live.js';
// board.js and calendar.js run unbundled in these harnesses, so filter-bar.js is evaluated beside them with their own `element`.
const filterBar = readFileSync(new URL('../public/filter-bar.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');

const source = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const html = source('index.html');
const board = source('board.js');

class Node {
  value = ''; dataset = {}; events = {}; children = []; classList = { add() {}, remove() {}, toggle() {} };
  elements = { namedItem: () => new Node() };
  constructor(tag, text = '', className) { this.tag = tag; this.textContent = text; if (className) this.className = className; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  addEventListener(key, handler) { this.events[key] = handler; }
  async fire(key) { this.events[key]({ preventDefault() {} }); await setImmediate(); }
  querySelector() { return new Node(); }
  querySelectorAll() { return []; }
  contains() { return false; }
  get options() { return this.children; }
  reset() {} focus() {} showModal() { this.open = true; } close() { this.open = false; }
  all() { return [this, ...this.children.flatMap(child => child.all())]; }
}

const me = 'me@example.org';
const task = (id, fields) => ({ id, title: `T${id}`, description: '', priority: 'medium', labels: [], assignees: [me], due: null, state: 'pending', position: id, archived: false, checklist: [], links: [], commentCount: 0, ...fields });

// task-detail.js builds badges and avatars through the global document.
globalThis.document = { createElement: tag => new Node(tag), createTextNode: text => new Node('#text', text) };

async function home({ tasks, events, resources = [], favorites = [] }) {
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, Object.assign(new Node(), { id })]));
  nodes['filter-label'].append(new Node('option'));
  let login;
  const context = {
    ...detail, describeChange, shouldNotify, element: (tag, text, className) => new Node(tag, text, className),
    setTimeout: () => 0, clearTimeout() {}, URL,
    document: { getElementById: id => nodes[id], createElementNS: (_ns, tag) => new Node(tag), querySelectorAll: () => [], head: { append: script => script.events.load() } },
    window: { matchMedia: () => new Node() }, navigator: {},
    google: { accounts: { id: { initialize: options => { login = options.callback; }, renderButton() {} } } },
    attachTaskDrag: () => ({ cancel() {}, active: () => false }),
    createLiveConnection: () => ({ start() {}, stop() {} }),
    createCalendar: () => ({ refresh() {}, reset() {} }),
    FormData: class { get() { return ''; } getAll() { return []; } *[Symbol.iterator]() {} },
    async fetch(path, { method } = {}) {
      return { ok: true, status: 200, json: async () => (method ?? 'GET') !== 'GET' ? {} :
        { tasks, me, members: [{ email: me, name: 'Yo' }], events, resources, categories: [], favorites } };
    },
  };
  await runInNewContext(`(async () => {${filterBar}
${board.replace(/^import .*$/gm, '')}})()`, context);
  login({ credential: 'synthetic' });
  for (let turn = 0; turn < 10; turn += 1) await setImmediate();
  const texts = id => nodes[id].all().map(node => node.textContent).filter(Boolean);
  return { nodes, texts };
}

test('Inicio lists only my open tasks, soonest deadline first, and opens the board on click', async () => {
  const { nodes, texts } = await home({ events: [], tasks: [
    task(1, { title: 'Sin fecha' }),
    task(2, { title: 'Pronto', due: '2099-01-02', priority: 'urgent' }),
    task(3, { title: 'Antes', due: '2099-01-01', dueTime: '18:00' }),
    task(4, { title: 'Hecha', state: 'done' }),
    task(5, { title: 'Archivada', archived: true }),
    task(6, { title: 'De otra persona', assignees: ['other@example.org'] }),
  ] });
  const titles = nodes['home-tasks'].children.map(item => item.all().find(node => node.tag === 'button').textContent);
  assert.deepEqual(titles, ['Antes', 'Pronto', 'Sin fecha']);
  assert.equal(nodes['home-tasks-count'].textContent, '3');
  assert.equal(nodes['home-tasks-status'].textContent, '');
  assert.ok(texts('home-tasks').includes('Pendiente · Sin fecha límite'));
  await nodes['home-tasks'].children[0].all().find(node => node.tag === 'button').fire('click');
  assert.equal(nodes['task-view'].hidden, false);
  assert.equal(nodes['home-view'].hidden, true);
  assert.equal(nodes.editor.open, true);
});

test('Inicio shows an empty state when nothing is assigned to me', async () => {
  const { nodes } = await home({ events: [], tasks: [task(1, { assignees: [] })] });
  assert.deepEqual(nodes['home-tasks'].children, []);
  assert.equal(nodes['home-tasks-count'].textContent, '0');
  assert.equal(nodes['home-tasks-status'].textContent, 'No tienes tareas abiertas asignadas.');
});

test('Inicio shows the next three events that have not ended, with their category', async () => {
  const at = (day, hour) => `2099-01-0${day}T${hour}:00:00.000Z`;
  const event = (id, day) => ({ id, title: `E${id}`, type: 'Reuniones', participants: [], start: at(day, '10'), end: at(day, '11') });
  const past = { id: 0, title: 'Pasado', type: 'Reuniones', participants: [], start: '2000-01-01T10:00:00.000Z', end: '2000-01-01T11:00:00.000Z' };
  const { nodes, texts } = await home({ tasks: [], events: [past, event(1, 1), event(2, 2), event(3, 3), event(4, 4)] });
  assert.deepEqual(nodes['home-events'].children.map(item => item.all().find(node => node.tag === 'strong').textContent), ['E1', 'E2', 'E3']);
  assert.ok(texts('home-events').includes('Reuniones'));
  assert.equal(nodes['home-events'].children[0].children[0].dataset.category, 'Reuniones');
  assert.equal(nodes['home-events-status'].textContent, '');
  assert.ok(!texts('home-events').includes('Pasado'));
});

const resource = (id, category, fields) => ({ id, category, name: `R${id}`, description: `Descripción ${id}`, url: null, archived: false, ...fields });

test('Inicio header has only title and description: no new-task button', async () => {
  assert.ok(!html.includes('home-new-task'));
  assert.ok(!board.includes('home-new-task'));
  const heading = html.match(/<section id="home-view"[\s\S]*?<div class="home-grid">/)[0];
  assert.ok(!heading.includes('<button'));
  assert.match(heading, /<h2 id="home-title">[^<]+<\/h2><p>[^<]+<\/p>/);
});

test('favorites are whole rows: links open in a new tab, contacts open the directory by category', async () => {
  const { nodes } = await home({ events: [], tasks: [], favorites: [1, 2, 3, 4], resources: [
    resource(1, 'drive', { name: 'Vídeos', url: 'https://example.org/v' }),
    resource(2, 'contact', { name: 'Coach' }),
    resource(3, 'social', { name: 'Canal', url: 'https://example.org/c' }),
    resource(4, 'Patrocinios', { name: 'Marca', url: 'https://example.org/m' }),
  ] });
  const rows = nodes['home-favorites'].children.map(item => item.children[0]);
  assert.deepEqual(rows.map(row => row.tag), ['a', 'button', 'a', 'a']);
  assert.deepEqual(rows.map(row => row.className), Array(4).fill('resource-row'));
  const [drive, contact] = rows;
  assert.equal(drive.href, 'https://example.org/v');
  assert.equal(drive.target, '_blank');
  assert.equal(drive.rel, 'noopener noreferrer');
  assert.equal(contact.type, 'button');
  assert.equal(contact.href, undefined);
  for (const row of rows) {
    const [icon, text, arrow] = row.children;
    assert.equal(icon.tag, 'svg');
    assert.equal(arrow.tag, 'svg');
    assert.deepEqual(text.children.map(node => node.tag), ['strong', 'small']);
  }
  assert.deepEqual(rows[1].children[1].children.map(node => node.textContent), ['Coach', 'Descripción 2']);
  const shapes = rows.map(row => row.children[0].all().filter(node => node.tag === 'path').map(path => path.d).join('|'));
  assert.equal(new Set(shapes).size, 4); // folder, people, globe, generic link for the custom category.
  const chosen = [];
  Object.defineProperty(nodes['resource-filter'], 'value', { get: () => chosen.at(-1) ?? '', set: value => chosen.push(value) });
  await contact.fire('click');
  assert.equal(nodes['directory-view'].hidden, false);
  assert.equal(nodes['home-view'].hidden, true);
  assert.equal(chosen[0], 'contact');
});

const paths = node => node.all().filter(n => n.tag === 'path').map(path => path.d).join('|');

test('Drive documents on Inicio are file rows typed by their URL, with host, external-link attributes and hidden hint', async () => {
  const urls = [
    ['https://docs.google.com/document/d/1/edit', 'Documento', 'docs.google.com'],
    ['https://docs.google.com/spreadsheets/d/2/edit', 'Hoja de cálculo', 'docs.google.com'],
    ['https://drive.google.com/drive/folders/4', 'Carpeta', 'drive.google.com'],
    ['https://example.org/g', 'Enlace', 'example.org'],
  ];
  const { nodes, texts } = await home({ events: [], tasks: [], resources: [
    ...urls.map(([url], index) => resource(index + 1, 'drive', { name: `Doc ${index + 1}`, url })),
    resource(9, 'contact', { name: 'Coach', url: 'https://docs.google.com/document/d/9' }),
  ] });
  const rows = nodes['home-links'].children.map(item => item.children[0]);
  assert.equal(rows.length, 3, 'Inicio still shows at most three documents');
  const shapes = [];
  for (const [index, row] of rows.entries()) {
    const [tile, text, arrow, hint] = row.children;
    assert.equal(row.tag, 'a');
    assert.equal(row.className, 'resource-row file-row');
    assert.equal(row.href, urls[index][0]);
    assert.equal(row.target, '_blank');
    assert.equal(row.rel, 'noopener noreferrer');
    assert.equal(tile.className, 'file-tile');
    assert.equal(tile.children[0].tag, 'svg');
    assert.deepEqual(text.children.map(node => node.textContent), [`Doc ${index + 1}`, `${urls[index][1]} · ${urls[index][2]}`]);
    assert.equal(arrow.tag, 'svg');
    assert.equal(arrow.class, 'resource-row-arrow');
    assert.equal(hint.className, 'visually-hidden');
    assert.equal(hint.textContent, ' (se abre en otra pestaña)');
    shapes.push(paths(tile));
  }
  assert.equal(new Set(shapes).size, 3);
  assert.ok(!texts('home-links').includes('Coach'));
  assert.match(nodes['favorites-status'].textContent, /favorito/);
});

test('each file type has its own label and icon: doc, sheet, slides, folder and generic link', async () => {
  const kinds = ['https://docs.google.com/document/d/1', 'https://docs.google.com/spreadsheets/d/2', 'https://docs.google.com/presentation/d/3', 'https://drive.google.com/drive/folders/4', 'https://example.org/x'];
  const seen = [];
  const labels = [];
  for (const url of kinds) {
    const { nodes } = await home({ events: [], tasks: [], resources: [resource(1, 'drive', { name: 'X', url })] });
    const row = nodes['home-links'].children[0].children[0];
    seen.push(paths(row.children[0]));
    labels.push(row.children[1].children[1].textContent.split(' · ')[0]);
  }
  assert.deepEqual(labels, ['Documento', 'Hoja de cálculo', 'Presentación', 'Carpeta', 'Enlace']);
  assert.equal(new Set(seen).size, 5);
});

test('Inicio documents card: new title, no tiles or subtitle, footer buttons keep their ids and open the directory filtered', async () => {
  assert.match(html, /<h3 id="home-quick-title">Documentos del equipo<\/h3>/);
  for (const old of ['Accesos rápidos', 'Drive y documentos', 'Documentos de Drive', 'quick-links', 'card-subtitle']) assert.ok(!html.includes(old), old);
  assert.match(html, /<div class="card-foot">[\s\S]*<button id="home-drive" type="button"[^>]*>[\s\S]*Todo el directorio<\/button>[\s\S]*<button id="home-contacts" type="button"[^>]*>[\s\S]*Contactos<\/button>[\s\S]*<\/div>/);
  for (const [id, value] of [['home-drive', 'drive'], ['home-contacts', 'contact']]) {
    const { nodes } = await home({ events: [], tasks: [], resources: [] });
    const chosen = [];
    Object.defineProperty(nodes['resource-filter'], 'value', { get: () => chosen.at(-1) ?? '', set: v => chosen.push(v) });
    await nodes[id].fire('click');
    assert.equal(nodes['directory-view'].hidden, false);
    assert.equal(nodes['home-view'].hidden, true);
    assert.equal(chosen[0], value);
  }
});

test('Inicio documents card explains an empty list', async () => {
  const { nodes } = await home({ events: [], tasks: [], resources: [] });
  assert.equal(nodes['home-status'].textContent, 'Todavía no hay documentos de Drive.');
});

test('Tareas shows active filters as chips; one chip clears only its filter, Limpiar clears all', async () => {
  const { nodes } = await home({ events: [], tasks: [
    task(1, { title: 'Alta mía', priority: 'high' }),
    task(2, { title: 'Alta ajena', priority: 'high', assignees: ['other@example.org'] }),
    task(3, { title: 'Baja mía', priority: 'low' }),
  ] });
  for (const [id, values] of [['filter-priority', [['high', 'Alta'], ['low', 'Baja']]], ['filter-assignee', [['__me', 'Mis tareas']]]]) {
    for (const [value, text] of values) nodes[id].append(Object.assign(new Node('option', text), { value }));
  }
  const chips = () => nodes['filter-chips'].children.map(chip => chip.textContent);
  const titles = () => nodes.board.all().filter(node => node.tag === 'h3').map(node => node.textContent);
  assert.equal(nodes['filter-chips'].hidden, true);
  assert.deepEqual(chips(), []);
  assert.equal(nodes['filters-toggle'].textContent, 'Filtros');
  nodes['filter-priority'].value = 'high';
  await nodes['filter-priority'].fire('change');
  nodes['filter-assignee'].value = '__me';
  await nodes['filter-assignee'].fire('change');
  nodes['task-search'].value = 'alta';
  await nodes['task-search'].fire('input');
  assert.deepEqual(chips(), ['× Búsqueda: «alta»', '× Mis tareas', '× Prioridad: Alta', 'Limpiar']);
  assert.equal(nodes['filter-chips'].hidden, false);
  assert.equal(nodes['filters-toggle'].textContent, 'Filtros · 2', 'the search sits on the bar and is not counted');
  assert.deepEqual(titles(), ['Alta mía']);
  await nodes['filter-chips'].children[1].fire('click');
  assert.equal(nodes['filter-assignee'].value, '');
  assert.equal(nodes['filter-priority'].value, 'high');
  assert.equal(nodes['task-search'].value, 'alta');
  assert.deepEqual(chips(), ['× Búsqueda: «alta»', '× Prioridad: Alta', 'Limpiar']);
  assert.equal(nodes['filters-toggle'].textContent, 'Filtros · 1');
  assert.deepEqual(titles(), ['Alta mía', 'Alta ajena']);
  await nodes['filter-chips'].children.at(-1).fire('click');
  assert.deepEqual([nodes['task-search'].value, nodes['filter-priority'].value, nodes['filter-assignee'].value], ['', '', '']);
  assert.deepEqual(chips(), []);
  assert.equal(nodes['filter-chips'].hidden, true);
  assert.equal(nodes['filters-toggle'].textContent, 'Filtros');
  assert.equal(titles().length, 3);
});

test('Directorio uses the same bar: search, Filtros panel and chips', async () => {
  const { nodes } = await home({ events: [], tasks: [], resources: [resource(1, 'drive', { name: 'Guía' }), resource(2, 'contact', { name: 'Coach' })] });
  nodes['resource-filter'].append(Object.assign(new Node('option', 'Contactos'), { value: 'contact' }));
  nodes['resource-search'].value = 'coa';
  await nodes['resource-search'].fire('input');
  nodes['resource-filter'].value = 'contact';
  await nodes['resource-filter'].fire('change');
  const chips = () => nodes['directory-chips'].children.map(chip => chip.textContent);
  assert.deepEqual(chips(), ['× Búsqueda: «coa»', '× Categoría: Contactos', 'Limpiar']);
  assert.equal(nodes['directory-filters-toggle'].textContent, 'Filtros · 1');
  await nodes['directory-chips'].children[1].fire('click');
  assert.equal(nodes['resource-filter'].value, '');
  assert.equal(nodes['resource-search'].value, 'coa');
  await nodes['directory-chips'].children.at(-1).fire('click');
  assert.equal(nodes['resource-search'].value, '');
  assert.equal(nodes['directory-chips'].hidden, true);
  assert.equal(nodes['directory-filters-toggle'].textContent, 'Filtros');
});
