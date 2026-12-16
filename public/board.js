import { createCalendar } from './calendar.js';
import { attachTaskDrag } from './task-drag.js';
import { createLiveConnection, describeChange, shouldNotify, urlBase64ToUint8Array } from './live.js';
import { bindFilterToggle, renderFilterChips, syncFilterButton } from './filter-bar.js';
import { avatar, cardMeta, cardSubtasks, element, filtersActive, formatDay, labelChips, matchesFilters, memberName, plural, priorityBadge, renderDetail, usedLabels } from './task-detail.js';

const byId = id => document.getElementById(id);
const board = byId('board');
const notice = byId('notice');
const editor = byId('editor');
const entry = byId('entry');
let editingTask = null;
const states = [['pending', 'Pendiente'], ['in_progress', 'En curso'], ['done', 'Hecha']];
const stateName = state => states.find(([value]) => value === state)?.[1] ?? String(state);
const maxLabels = 8;
let credential = '';
let generation = 0;
let busy = false;
let tasks = [];
let me = '';
let members = [];
let detail = null;
let formLabels = [];
const expandedCards = new Set();
let pending = null;
let localId = 0;
let saving = false;
let archivedView = false;
let archivedResources = false;
let resources = [];
let favorites = new Set();
let directoryRevision = 0;
let directoryLoaded = false;
let editingResource = null;
let deleting = null;
let live = null;
let baseline = '';
let dirtyTasks = false;
let dirtyResources = false;
let dirtyCalendar = false;
let refreshing = false;
let refreshTimer = null;
const touched = new Map();
const conflictBar = byId('conflict-bar');
const toastBox = byId('live-notices');
const sessionLost = 'La cuenta no está invitada o la sesión venció. Vuelve a entrar con Google.';
const resourceForm = byId('resource-form');
const resourceEditor = byId('resource-editor');
const categoryFilter = byId('resource-filter');
const categoryField = resourceForm.elements.namedItem('category');
const calendarView = byId('calendar-view');
const calendar = createCalendar(calendarView, {
  me: () => me,
  members: () => members,
  async request(path, method, body) {
    try {
      const response = await api(path, method, body);
      if (response?.ok) return await response.json();
    } catch {
      // The server may have applied the change even if the response was lost.
    }
    throw new Error('No se pudo confirmar la operación. Actualiza el calendario antes de reintentar.');
  },
});
const resourceView = byId('resource-view');
const confirmDialog = byId('confirm-dialog');
const categories = { drive: 'Drive', contact: 'Contacto', social: 'Redes' };
const tabList = byId('column-tabs');
const mobile = window.matchMedia('(max-width: 760px)');
let selectedState = 'pending';
const taskDrag = attachTaskDrag({
  board,
  tabs: tabList,
  states,
  getTask: id => tasks.find(task => task.id === id),
  isBusy: () => busy || !credential,
  moveTask,
  announce: message => { notice.textContent = message; },
});

const filters = () => ({ query: byId('task-search').value, label: byId('filter-label').value, assignee: byId('filter-assignee').value, priority: byId('filter-priority').value });
const columnTabs = states.map(([state, title]) => {
  const tab = element('button');
  tab.type = 'button';
  tab.id = `tab-${state}`;
  tab.className = 'column-tab';
  tab.dataset.tabState = state;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', `panel-${state}`);
  tab.append(element('span', title, 'tab-label'), element('span', '0', 'tab-count'));
  return tab;
});
tabList.append(...columnTabs);

/** Mobile shows one lane at a time (tab panel); on desktop every lane stays visible and unlabelled by tabs. */
function syncTabs(counts) {
  const small = mobile.matches;
  for (const tab of columnTabs) {
    const selected = tab.dataset.tabState === selectedState;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (counts) tab.querySelector('.tab-count').textContent = String(counts[tab.dataset.tabState]);
  }
  for (const lane of board.querySelectorAll('.lane')) {
    const state = lane.dataset.state;
    lane.hidden = small && state !== selectedState;
    if (small) lane.setAttribute('role', 'tabpanel'); else lane.removeAttribute('role');
    lane.setAttribute('aria-labelledby', small ? `tab-${state}` : `lane-${state}`);
  }
}

function selectTab(state, focus = false) {
  if (!states.some(([value]) => value === state)) return;
  if (state !== selectedState) taskDrag.cancel({ focus: false });
  selectedState = state;
  syncTabs();
  if (focus) byId(`tab-${state}`).focus();
}

// Registered after attachTaskDrag, so a tap that moved a picked task has already prevented the default.
tabList.addEventListener('click', event => {
  const tab = event.target.closest('[data-tab-state]');
  if (!tab || event.defaultPrevented) return;
  selectTab(tab.dataset.tabState);
});
tabList.addEventListener('keydown', event => {
  const tab = event.target.closest('[data-tab-state]');
  if (!tab) return;
  const index = columnTabs.indexOf(tab);
  const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: columnTabs.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  selectTab(columnTabs[(next + columnTabs.length) % columnTabs.length].dataset.tabState, true);
});
mobile.addEventListener('change', () => { taskDrag.cancel({ focus: false }); syncTabs(); });

const filterToggle = byId('filters-toggle');
const taskFilterPanel = bindFilterToggle(byId('task-filters'), filterToggle);
const chosenText = select => {
  const chosen = Array.from(select.options ?? []).find(item => item.value === select.value);
  return chosen?.textContent || select.value;
};
/** Active task filters as chip descriptors: the search sits on the bar, the rest live in the panel. */
function taskFilterList() {
  const list = [];
  const add = (id, label, panel) => { if (byId(id).value.trim()) list.push({ label, panel, clear: () => { byId(id).value = ''; } }); };
  add('task-search', `Búsqueda: «${byId('task-search').value.trim()}»`, false);
  add('filter-label', `Etiqueta: ${byId('filter-label').value}`);
  const assignee = byId('filter-assignee');
  add('filter-assignee', assignee.value === '__me' || assignee.value === '__none' ? chosenText(assignee) : `Responsable: ${chosenText(assignee)}`);
  add('filter-priority', `Prioridad: ${chosenText(byId('filter-priority'))}`);
  return list;
}
function syncFilterToggle() {
  const list = taskFilterList();
  syncFilterButton(filterToggle, list);
  renderFilterChips(byId('filter-chips'), list, { clear: () => render(), focus: () => filterToggle.focus() });
}
const directoryToggle = byId('directory-filters-toggle');
const directoryFilterPanel = bindFilterToggle(byId('directory-filters'), directoryToggle);
function syncDirectoryFilters() {
  const list = [];
  const add = (control, label, panel) => { if (control.value.trim()) list.push({ label, panel, clear: () => { control.value = ''; } }); };
  add(byId('resource-search'), `Búsqueda: «${byId('resource-search').value.trim()}»`, false);
  add(categoryFilter, `Categoría: ${chosenText(categoryFilter)}`);
  if (!archivedResources) add(resourceView, `Mostrar: ${chosenText(resourceView)}`);
  syncFilterButton(directoryToggle, list);
  renderFilterChips(byId('directory-chips'), list, { clear: () => renderDirectory(), focus: () => directoryToggle.focus() });
}

const byPosition = (a, b) => a.position - b.position || a.id - b.id;
const madridClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

function resetDetail() {
  detail = null;
  conflictBar.hidden = true;
  formLabels = [];
  pending = null;
  byId('edit-only').hidden = true;
  byId('detail-status').textContent = '';
  byId('mode-hint').textContent = '';
  byId('link-error').textContent = '';
  for (const id of ['checklist', 'links', 'comments', 'history', 'label-chips', 'label-suggestions', 'assignees']) byId(id).replaceChildren();
  byId('checklist-progress').textContent = '';
  const subtasks = byId('checklist-details');
  subtasks.open = false;
  subtasks.hidden = true;
  delete subtasks.dataset.revealed;
  byId('add-subtasks').hidden = false;
  byId('comment-form').hidden = false;
  byId('history-details').open = false;
  byId('checklist-summary').textContent = 'Subtareas';
  byId('history-summary').textContent = 'Historial';
  byId('legacy-owner').hidden = true;
  for (const form of [byId('checklist-form'), byId('link-form'), byId('comment-form')]) form.reset();
  byId('label-input').value = '';
}

const storageKey = 'nx5.session';
const isHandle = value => typeof value === 'string' && /^nx5_[0-9a-f]{32}$/.test(value);
let storage;
let savedHandle;
try {
  storage = window.sessionStorage;
  savedHandle = storage?.getItem(storageKey);
} catch {
  storage = null;
}

function forgetHandle() {
  try { storage?.removeItem(storageKey); } catch { storage = null; }
}

function sessionRequest(method, token) {
  return fetch('/api/session', {
    method, cache: 'no-store', keepalive: method === 'DELETE',
    headers: { Authorization: `Bearer ${token}`, 'X-NX5-Session': '1' },
  });
}

function signOut(message) {
  forgetHandle();
  taskDrag.cancel({ focus: false });
  live?.stop();
  live = null;
  clearTimeout(refreshTimer);
  refreshTimer = null;
  dirtyTasks = dirtyResources = dirtyCalendar = false;
  calendar.reset();
  touched.clear();
  toastBox.replaceChildren();
  byId('live-status').hidden = true;
  conflictBar.hidden = true;
  resetSettings();
  generation++;
  credential = '';
  tasks = [];
  me = '';
  members = [];
  selectedState = 'pending';
  taskFilterPanel.close();
  directoryFilterPanel.close();
  expandedCards.clear();
  saving = false;
  archivedView = false;
  archivedResources = false;
  deleting = null;
  busy = false;
  board.replaceChildren();
  byId('archived-list').replaceChildren();
  byId('archived-status').textContent = '';
  if (editor.open) editor.close();
  if (confirmDialog.open) confirmDialog.close();
  entry.reset();
  resetDetail();
  editingTask = null;
  byId('task-search').value = '';
  for (const id of ['filter-label', 'filter-assignee', 'filter-priority']) byId(id).value = '';
  syncFilterOptions();
  syncFilterToggle();
  syncTabs({ pending: 0, in_progress: 0, done: 0 });
  applyArchivedView();
  resources = [];
  favorites.clear();
  resourceView.value = '';
  syncCategories([]);
  byId('category-details').open = false;
  byId('category-name').value = '';
  byId('category-error').textContent = '';
  byId('home-favorites').replaceChildren();
  byId('favorites-status').textContent = '';
  directoryLoaded = false;
  editingResource = null;
  byId('resources').replaceChildren();
  byId('directory-status').textContent = '';
  byId('resource-error').textContent = '';
  byId('resource-search').value = '';
  byId('resource-filter').value = '';
  resourceView.value = '';
  applyArchivedResources();
  if (resourceEditor.open) resourceEditor.close();
  resourceForm.reset();
  byId('home-links').replaceChildren();
  byId('home-status').textContent = '';
  byId('home-tasks').replaceChildren();
  byId('home-tasks-status').textContent = '';
  byId('home-tasks-count').textContent = '0';
  clearHomeEvents();
  showView('home');
  setBusy(false);
  byId('team').hidden = true;
  byId('signin').hidden = false;
  window.google?.accounts?.id?.disableAutoSelect?.();
  notice.textContent = message;
  showLogin();
}

function setBusy(active) {
  busy = active;
  if (active) taskDrag.cancel({ focus: false });
  for (const control of document.querySelectorAll('#new-task, #refresh, #entry button, #entry input, #entry select, #entry textarea, #task-extra button, #task-extra input, #task-extra textarea, #dialog-actions button, #confirm-dialog button, #archived-list button, #toggle-archived, #toggle-archived-resources, #board select, #board button, #board input, #show-home, #home-drive, #home-contacts, #home-board, #home-calendar, #home-tasks button, #show-tasks, #show-calendar, #show-directory, #refresh-directory, #resource-form button, #resources button')) control.disabled = active;
  if (!active && editor.open) syncDueTime();
  byId('add-resource').disabled = active || !directoryLoaded;
  byId('create-category').disabled = active || !directoryLoaded;
  byId('category-name').disabled = active;
}

async function operate(path, method, body, onSuccess, onFailure = message => { notice.textContent = message; }, onUnauthorized = () => signOut(sessionLost)) {
  if (busy || !credential) return;
  const session = generation;
  setBusy(true);
  try {
    const response = await fetch(path, { method, headers: { Authorization: `Bearer ${credential}`, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
    if (session !== generation) return;
    if (response.status === 401) return onUnauthorized();
    if (!response.ok) throw Object.assign(new Error('Request failed'), { status: response.status });
    const data = await response.json();
    // Re-enable controls first so the success handler can move focus to them.
    if (session === generation) { setBusy(false); onSuccess(data); }
  } catch (error) {
    if (session === generation) setBusy(false);
    if (session === generation) onFailure('No se pudo confirmar la operación. Actualiza el tablón antes de reintentar.', error?.status);
  } finally {
    if (session === generation) setBusy(false);
  }
}

const columnOf = (state, skipId) => tasks.filter(task => task.state === state && !task.archived && task.id !== skipId).sort(byPosition);

/** Translate an index among the visible cards into an index among all active tasks of the column. */
function serverIndex(id, state, index) {
  const full = columnOf(state, id);
  const visible = full.filter(task => matchesFilters(task, filters(), me));
  if (index < visible.length) return full.indexOf(visible[index]);
  return visible.length ? full.indexOf(visible.at(-1)) + 1 : full.length;
}

function placeLocally(updated, index) {
  const column = columnOf(updated.state, updated.id);
  column.splice(Math.min(index, column.length), 0, updated);
  const positions = new Map(column.map((task, position) => [task.id, position]));
  tasks = tasks.filter(task => task.id !== updated.id).concat(updated).map(task => positions.has(task.id) ? { ...task, position: positions.get(task.id) } : task);
}

function moveTask(id, state, index) {
  const task = tasks.find(item => item.id === id);
  if (!task || !states.some(([value]) => value === state) || (task.state === state && index === undefined)) return;
  const target = index === undefined ? undefined : serverIndex(id, state, index);
  const reorder = task.state === state;
  return operate(`/api/tasks/${id}`, 'PATCH', target === undefined ? { state } : { state, index: target }, ({ task: updated }) => {
    placeLocally(updated, target ?? Infinity);
    render(updated.id);
    notice.textContent = reorder ? 'Tarea reordenada.' : `Tarea movida a ${stateName(updated.state)}.`;
  });
}

const fillOptions = (select, fixed, extra) => {
  const value = select.value;
  select.replaceChildren(...fixed, ...extra);
  select.value = [...select.options].some(option => option.value === value) ? value : '';
};
const option = (value, text) => { const node = element('option', text); node.value = value; return node; };

function syncFilterOptions() {
  const label = byId('filter-label');
  fillOptions(label, [label.options[0]], usedLabels(tasks).map(item => option(item, item)));
  const assignee = byId('filter-assignee');
  fillOptions(assignee, [...assignee.options].slice(0, 3), members.filter(member => member.email !== me).map(member => option(member.email, memberName(member.email, members))));
}

function renderNote(task) {
  const note = element('article');
  note.className = 'note';
  note.dataset.taskId = String(task.id);
  const head = element('div');
  head.className = 'note-head';
  head.append(priorityBadge(task.priority));
  note.append(head, element('h3', task.title));
  if (task.labels.length) note.append(labelChips(task.labels));
  const subtasks = task.checklist.length > 0;
  const expanded = subtasks && expandedCards.has(task.id);
  const [today, time] = madridClock.format(new Date()).split(' ');
  note.append(cardMeta(task, { members, today, time, expanded, onToggle: subtasks ? open => { if (open) expandedCards.add(task.id); else expandedCards.delete(task.id); } : undefined }));
  if (subtasks) note.append(cardSubtasks(task, { expanded, onTick: (item, box) => tickSubtask(task, item, box) }));
  const move = element('button', 'Mover');
  move.type = 'button';
  move.id = `state-${task.id}`;
  move.className = 'task-drag-handle';
  move.dataset.dragTask = String(task.id);
  move.setAttribute('aria-label', `Mover tarea: ${task.title}`);
  move.setAttribute('aria-pressed', 'false');
  move.title = 'Arrastra a otra columna o posición, o pulsa para elegir destino. Con teclado: flechas y Enter; Escape cancela.';
  const edit = element('button', 'Editar');
  edit.type = 'button';
  edit.id = `edit-task-${task.id}`;
  edit.className = 'edit-task';
  edit.setAttribute('aria-label', `Editar tarea: ${task.title}`);
  edit.addEventListener('click', () => openTask(task));
  const controls = element('div');
  controls.className = 'note-actions';
  controls.append(move, edit);
  note.append(controls);
  return note;
}

/** Tick a subtask straight from its card; the answer is the whole detail payload. */
function tickSubtask(task, item, box) {
  const boxId = box.id;
  return operate(`/api/tasks/${task.id}/checklist/${item.id}`, 'PATCH', { done: box.checked }, data => {
    tasks = tasks.map(entry => entry.id === data.task.id ? data.task : entry);
    render();
    byId(boxId)?.focus();
  }, message => { box.checked = !box.checked; notice.textContent = message; });
}

function render(focusId, focusControl = 'state') {
  taskDrag.cancel({ focus: false });
  // A task about to receive focus must sit in the visible tab.
  const focused = focusId && tasks.find(task => task.id === focusId && !task.archived);
  if (focused) selectedState = focused.state;
  syncFilterOptions();
  syncFilterToggle();
  const current = filters();
  const counts = {};
  const lanes = states.map(([state, title]) => {
    const lane = element('section');
    lane.className = 'lane';
    lane.dataset.state = state;
    const notes = columnOf(state).filter(task => matchesFilters(task, current, me));
    counts[state] = notes.length;
    lane.id = `panel-${state}`;
    const heading = element('h2', `${title} · ${notes.length}`);
    heading.id = `lane-${state}`;
    lane.setAttribute('aria-labelledby', heading.id);
    lane.append(heading);
    const destination = element('button', 'Mover aquí');
    destination.type = 'button';
    destination.className = 'task-drop-button';
    destination.dataset.dropState = state;
    destination.setAttribute('aria-label', `Mover tarea a ${title}`);
    destination.hidden = true;
    lane.append(destination);
    if (!notes.length) {
      const empty = element('p', filtersActive(current) ? 'Ninguna tarea coincide con los filtros.' : 'No hay notas en este estado.');
      empty.className = 'empty';
      lane.append(empty);
    }
    for (const task of notes) lane.append(renderNote(task));
    return lane;
  });
  board.replaceChildren(...lanes);
  syncTabs(counts);
  renderArchived();
  renderHomeTasks();
  if (focusId) (byId(`${focusControl}-${focusId}`) ?? byId('new-task')).focus();
}

const eventDay = new Intl.DateTimeFormat('es', { weekday: 'short', day: 'numeric', month: 'short' });
const eventClock = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' });
const localDate = date => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

function clearHomeEvents() {
  byId('home-events').replaceChildren();
  byId('home-events-status').textContent = '';
}

/** Inicio: the next three events that have not ended, from the same endpoint as Calendario. */
async function loadHomeEvents() {
  const session = generation;
  const data = await silentGet('/api/calendar');
  if (session !== generation || !credential) return;
  if (!Array.isArray(data?.events)) { byId('home-events-status').textContent = 'No se pudieron cargar los eventos. Abre el calendario para reintentar.'; return; }
  const now = Date.now();
  const upcoming = data.events.filter(event => Date.parse(event.end) > now).slice(0, 3);
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  byId('home-events-status').textContent = upcoming.length ? '' : 'No hay eventos próximos.';
  byId('home-events').replaceChildren(...upcoming.map(event => {
    const start = new Date(event.start);
    const item = element('li');
    const mark = element('span', undefined, 'cal-marker');
    mark.dataset.category = event.type;
    mark.setAttribute('aria-hidden', 'true');
    const text = element('div', undefined, 'home-item');
    text.append(element('strong', event.title), element('small', event.type));
    const when = element('div', eventClock.format(start), 'home-when');
    const day = localDate(start) === localDate(today) ? 'Hoy' : localDate(start) === localDate(tomorrow) ? 'Mañana' : eventDay.format(start);
    when.append(element('small', day));
    item.append(mark, text, when);
    return item;
  }));
}

/** Inicio: open tasks assigned to the signed-in member, soonest deadline first. */
function renderHomeTasks() {
  const mine = tasks.filter(task => !task.archived && task.state !== 'done' && me && task.assignees.includes(me))
    .sort((a, b) => (a.due || '9999') .localeCompare(b.due || '9999') || (a.dueTime || '23:59').localeCompare(b.dueTime || '23:59'));
  const [today, time] = madridClock.format(new Date()).split(' ');
  byId('home-tasks-count').textContent = String(mine.length);
  byId('home-tasks-status').textContent = mine.length ? '' : 'No tienes tareas abiertas asignadas.';
  byId('home-tasks').replaceChildren(...mine.slice(0, 5).map(task => {
    const item = element('li');
    const text = element('div', undefined, 'home-item');
    const open = element('button', task.title, 'text-button home-open');
    open.type = 'button';
    open.addEventListener('click', () => { showView('task'); openTask(task); });
    const deadline = task.dueTime || '23:59';
    const late = task.due && (task.due < today || (task.due === today && deadline < time));
    text.append(open, element('small', `${stateName(task.state)} · ${task.due ? `${formatDay(task.due)} · ${deadline}${late ? ' (vencida)' : ''}` : 'Sin fecha límite'}`, late ? 'is-overdue' : undefined));
    item.append(text, priorityBadge(task.priority));
    return item;
  }));
}

function renderArchived() {
  const current = filters();
  const archived = tasks.filter(task => task.archived && matchesFilters(task, current, me)).sort(byPosition);
  byId('archived-status').textContent = archived.length ? plural(archived.length, 'tarea archivada', 'tareas archivadas') :
    (filtersActive(current) ? 'Ninguna tarea archivada coincide con los filtros.' : 'No hay tareas archivadas.');
  byId('archived-list').replaceChildren(...archived.map(task => {
    const row = element('li');
    const text = element('div');
    text.append(element('strong', task.title), element('small', `Estado: ${stateName(task.state)}`));
    if (task.labels.length) text.append(labelChips(task.labels));
    const restore = element('button', 'Restaurar');
    restore.type = 'button';
    restore.id = `restore-task-${task.id}`;
    restore.setAttribute('aria-label', `Restaurar tarea: ${task.title}`);
    restore.addEventListener('click', () => archiveTask(task, false));
    const remove = element('button', 'Borrar definitivamente');
    remove.type = 'button';
    remove.className = 'danger';
    remove.setAttribute('aria-label', `Borrar definitivamente: ${task.title}`);
    remove.addEventListener('click', () => askDelete(task));
    const actions = element('div');
    actions.className = 'note-actions';
    actions.append(restore, remove);
    row.append(text, actions);
    return row;
  }));
}

function applyArchivedView() {
  board.hidden = archivedView;
  tabList.hidden = archivedView;
  byId('archived-view').hidden = !archivedView;
  const toggle = byId('toggle-archived');
  toggle.textContent = archivedView ? 'Volver al tablero' : 'Ver archivadas';
  toggle.setAttribute('aria-pressed', String(archivedView));
}

function archiveTask(task, archived) {
  return operate(`/api/tasks/${task.id}`, 'PATCH', { archived }, ({ task: updated }) => {
    tasks = tasks.map(item => item.id === updated.id ? updated : item);
    if (editor.open) editor.close();
    render();
    notice.textContent = archived ? 'Tarea archivada.' : 'Tarea restaurada.';
    (byId(archived ? 'new-task' : (archivedView ? 'toggle-archived' : `edit-task-${updated.id}`)) ?? byId('new-task')).focus();
  });
}

function askDelete(task) {
  if (busy) return;
  deleting = task.id;
  byId('confirm-text').textContent = `Vas a borrar «${task.title}» y su historial. No se puede deshacer.`;
  confirmDialog.showModal();
}

byId('confirm-cancel').addEventListener('click', () => { if (!busy) { deleting = null; confirmDialog.close(); } });
confirmDialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); else deleting = null; });
byId('confirm-form').addEventListener('submit', event => {
  event.preventDefault();
  const id = deleting;
  const task = tasks.find(item => item.id === id);
  if (!task || !task.archived) { confirmDialog.close(); return; }
  operate(`/api/tasks/${id}`, 'DELETE', undefined, () => {
    tasks = tasks.filter(item => item.id !== id);
    deleting = null;
    confirmDialog.close();
    render();
    byId('toggle-archived').focus();
    notice.textContent = 'Tarea borrada definitivamente.';
  }, message => { confirmDialog.close(); notice.textContent = message; });
});

function refresh(onUnauthorized) {
  return operate('/api/tasks', 'GET', undefined, data => {
    tasks = data.tasks;
    render();
    byId('signin').hidden = true;
    byId('team').hidden = false;
    notice.textContent = 'Tablón actualizado.';
  }, undefined, onUnauthorized);
}

function loadMembers() {
  return operate('/api/members', 'GET', undefined, data => {
    me = data.me;
    members = data.members;
    render();
  }, () => { notice.textContent = 'No se pudo cargar la lista de miembros. Actualiza el tablón para reintentar.'; });
}

byId('refresh').addEventListener('click', () => { Promise.resolve(refresh()).then(() => loadMembers()); });
/** Explicit sign-out also stops this device from receiving the previous member's notifications. */
function explicitSignOut() {
  const token = credential;
  signOut('Has salido del tablón.');
  if (token) unsubscribeDevice(token).then(() => {
    if (isHandle(token)) return sessionRequest('DELETE', token).catch(() => {});
  });
}
for (const id of ['signout', 'signout-mobile']) byId(id).addEventListener('click', explicitSignOut);
for (const id of ['task-search', 'filter-label', 'filter-assignee', 'filter-priority']) {
  byId(id).addEventListener(id === 'task-search' ? 'input' : 'change', () => render());
}
byId('toggle-archived').addEventListener('click', () => {
  if (busy) return;
  archivedView = !archivedView;
  taskDrag.cancel({ focus: false });
  applyArchivedView();
});

function renderFormLabels() {
  byId('label-chips').replaceChildren(...formLabels.map(label => {
    const chip = element('li', undefined, 'chip');
    const remove = element('button', 'Quitar');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Quitar etiqueta ${label}`);
    remove.addEventListener('click', () => { formLabels = formLabels.filter(item => item !== label); renderFormLabels(); byId('label-input').focus(); });
    chip.append(element('span', label), remove);
    return chip;
  }));
  const suggestions = usedLabels(tasks).filter(label => !formLabels.some(item => item.toLocaleLowerCase('es') === label.toLocaleLowerCase('es')));
  byId('label-suggestions').replaceChildren(...suggestions.map(label => {
    const button = element('button', label);
    button.type = 'button';
    button.className = 'chip suggestion';
    button.setAttribute('aria-label', `Usar etiqueta ${label}`);
    button.addEventListener('click', () => addFormLabel(label));
    return button;
  }));
}

function addFormLabel(value) {
  const label = value.trim();
  if (!label) return true;
  if (formLabels.some(item => item.toLocaleLowerCase('es') === label.toLocaleLowerCase('es'))) return true;
  if (formLabels.length >= maxLabels) { byId('form-error').textContent = `Como máximo ${maxLabels} etiquetas.`; return false; }
  byId('form-error').textContent = '';
  formLabels.push(label);
  renderFormLabels();
  return true;
}

byId('add-label').addEventListener('click', () => { const input = byId('label-input'); if (addFormLabel(input.value)) input.value = ''; input.focus(); });
byId('label-input').addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ',') return;
  event.preventDefault();
  if (addFormLabel(event.target.value)) event.target.value = '';
});

function renderAssigneeOptions(selected) {
  const emails = [...new Set([...members.map(member => member.email), ...selected])];
  byId('assignees').replaceChildren(...emails.map(email => {
    const label = element('label');
    label.className = 'assignee-option';
    const box = element('input');
    box.type = 'checkbox';
    box.name = 'assignee';
    box.value = email;
    box.checked = selected.includes(email);
    label.append(box, avatar(email, members), element('span', memberName(email, members)));
    return label;
  }));
  if (!emails.length) byId('assignees').append(element('p', 'No hay miembros para asignar.'));
}

function renderLocal() {
  renderDetail({ task: { id: null, checklist: pending.checklist, links: pending.links }, comments: pending.comments, history: [] }, detailContext);
  byId('comment-form').hidden = pending.comments.length > 0;
}

/** Create mode: keep links, subtasks and the first comment locally until the task is saved. */
function localMutate(path, method, body, focusId) {
  byId('link-error').textContent = '';
  if (!pending || saving) return;
  const [, key, itemId] = /\/(checklist|links|comments)(?:\/(\d+))?$/.exec(path) ?? [];
  if (!key) return;
  if (method === 'POST') {
    if (key === 'comments') pending.comments = [{ id: ++localId, author: me, body: body.body, createdAt: new Date().toISOString() }];
    else pending[key].push({ id: ++localId, ...(key === 'checklist' ? { text: body.text, done: false } : body) });
    for (const form of [byId('checklist-form'), byId('link-form'), byId('comment-form')]) form.reset();
  } else if (method === 'DELETE') pending[key] = pending[key].filter(item => item.id !== Number(itemId));
  renderLocal();
  byId(focusId)?.focus();
}

/** Run a checklist, link or comment request; the answer is the whole detail payload. */
function mutate(path, method, body, focusId) {
  if (editingTask === null) return localMutate(path, method, body, focusId);
  byId('link-error').textContent = '';
  const id = editingTask;
  return operate(path, method, body, data => {
    detail = data;
    tasks = tasks.map(item => item.id === data.task.id ? data.task : item);
    if (editingTask === id) {
      renderDetail(detail, detailContext);
      if (method === 'POST') for (const form of [byId('checklist-form'), byId('link-form'), byId('comment-form')]) form.reset();
    }
    render();
    byId(focusId)?.focus();
  }, (message, status) => {
    if (path.endsWith('/links') && status === 400) byId('link-error').textContent = 'El enlace debe ser HTTPS y no puede incluir contraseñas ni tokens.';
    else byId('detail-status').textContent = message;
    byId(focusId)?.focus();
  });
}
const detailContext = { get members() { return members; }, get me() { return me; }, get local() { return editingTask === null; }, stateName, mutate };

function syncDueTime() {
  const time = entry.elements.namedItem('dueTime');
  const dated = Boolean(entry.elements.namedItem('due').value);
  time.disabled = busy || !dated;
  if (!dated) time.value = '';
}
entry.addEventListener('input', event => { if (event.target.name === 'due') syncDueTime(); });

const taskFields = ['title', 'description', 'priority', 'due', 'dueTime'];

function openTask(task) {
  if (busy) return;
  editingTask = task?.id ?? null;
  entry.reset();
  resetDetail();
  byId('form-error').textContent = '';
  byId('editor-title').textContent = task ? 'Editar nota' : 'Nueva nota';
  byId('save-task').textContent = task ? 'Guardar cambios' : 'Agregar nota';
  if (task) for (const key of taskFields) entry.elements.namedItem(key).value = task[key] ?? '';
  syncDueTime();
  formLabels = [...(task?.labels ?? [])];
  renderFormLabels();
  renderAssigneeOptions(task?.assignees ?? []);
  baseline = formState();
  if (task?.legacyOwner) {
    byId('legacy-owner').textContent = `Responsable anterior (solo lectura): ${task.legacyOwner}`;
    byId('legacy-owner').hidden = false;
  }
  byId('edit-only').hidden = !task;
  byId('mode-hint').textContent = task ? 'En una nota existente, los enlaces, subtareas y comentarios se guardan al momento.' : 'Los enlaces, subtareas y el comentario se guardan al pulsar «Agregar nota».';
  if (!task) { pending = { links: [], checklist: [], comments: [] }; renderLocal(); }
  editor.showModal();
  editor.scrollTop = 0;
  if (!task) return;
  byId('detail-status').textContent = 'Cargando detalles…';
  const id = task.id;
  operate(`/api/tasks/${id}`, 'GET', undefined, data => {
    byId('detail-status').textContent = '';
    if (editingTask !== id || !editor.open) return;
    detail = data;
    renderDetail(detail, detailContext);
    entry.elements.namedItem('title').focus();
  }, () => { byId('detail-status').textContent = 'No se pudieron cargar los detalles. Cierra y vuelve a abrir la tarea.'; });
}
byId('new-task').addEventListener('click', () => openTask());
byId('cancel').addEventListener('click', () => { if (!busy && !saving) editor.close(); });
editor.addEventListener('cancel', event => { if (busy || saving) event.preventDefault(); });
byId('add-subtasks').addEventListener('click', () => {
  const subtasks = byId('checklist-details');
  subtasks.dataset.revealed = 'true';
  subtasks.hidden = false;
  subtasks.open = true;
  byId('add-subtasks').hidden = true;
  byId('checklist-text').focus();
});
editor.addEventListener('close', () => { if (!credential) return; editingTask = null; });
byId('archive-task').addEventListener('click', () => {
  const task = tasks.find(item => item.id === editingTask);
  if (task) archiveTask(task, true);
});
const validLink = (title, url) => {
  if (!title || !/^https:\/\//i.test(url)) return false;
  try { const parsed = new URL(url); return !parsed.username && !parsed.password; } catch { return false; }
};
const linkHint = 'Indica un título y un enlace HTTPS, sin contraseñas ni tokens.';

/** Queue whatever is typed in the link, subtask and comment inputs; false when something is invalid. */
function queueTypedInputs() {
  const title = byId('link-title').value.trim();
  const url = byId('link-url').value.trim();
  if (title || url) {
    if (!validLink(title, url)) { byId('link-error').textContent = linkHint; byId('link-title').focus(); return false; }
    localMutate('/api/tasks/null/links', 'POST', { title, url }, 'link-title');
  }
  const text = byId('checklist-text').value.trim();
  if (text) localMutate('/api/tasks/null/checklist', 'POST', { text }, 'checklist-text');
  const comment = byId('comment-body-input').value.trim();
  if (comment) {
    if (pending.comments.length) { byId('form-error').textContent = 'Solo puedes añadir un comentario antes de guardar la nota.'; return false; }
    localMutate('/api/tasks/null/comments', 'POST', { body: comment }, 'comment-body-input');
  }
  return true;
}

/** Promise wrapper around `operate`: the detail payload on success, null on any failure. */
function run(path, method, body) {
  return new Promise(resolve => { operate(path, method, body, resolve, () => resolve(null)).then(() => resolve(null)); });
}

/** Send the queued links, subtasks and comment of a just-created task, then close or fall back to edit mode. */
async function saveQueued(task, queue, session) {
  const failed = [];
  let latest = null;
  for (const item of queue) {
    if (session !== generation) return;
    const result = await run(`/api/tasks/${task.id}/${item.path}`, 'POST', item.body);
    if (result) latest = result; else failed.push(item);
  }
  if (session !== generation) return;
  if (latest) tasks = tasks.map(entry => entry.id === latest.task.id ? latest.task : entry);
  if (!failed.length) {
    saving = false;
    editor.close();
    render(task.id, 'state');
    notice.textContent = 'Nota agregada a Pendiente.';
    return;
  }
  // Keep the dialog open on the created task so nothing is duplicated and the failures can be retried by hand.
  pending = null;
  byId('editor-title').textContent = 'Editar nota';
  byId('save-task').textContent = 'Guardar cambios';
  byId('edit-only').hidden = false;
  byId('comment-form').hidden = false;
  byId('mode-hint').textContent = 'En una nota existente, los enlaces, subtareas y comentarios se guardan al momento.';
  const summary = `La nota se creó, pero no se pudo guardar: ${failed.map(item => `${item.kind} «${item.label}»`).join(', ')}. Vuelve a añadirlo desde aquí.`;
  render(task.id, 'state');
  const data = latest ?? await run(`/api/tasks/${task.id}`, 'GET');
  if (session !== generation) return;
  saving = false;
  if (data) { detail = data; renderDetail(detail, detailContext); byId('detail-status').textContent = summary; }
  else { for (const id of ['checklist', 'links', 'comments']) byId(id).replaceChildren(); byId('detail-status').textContent = `${summary} No se pudieron cargar los detalles.`; }
}

entry.addEventListener('submit', event => {
  event.preventDefault();
  if (saving) return;
  const data = new FormData(entry);
  const title = String(data.get('title')).trim();
  if (!title) {
    byId('form-error').textContent = 'Completa el título de la tarea.';
    return;
  }
  if (!addFormLabel(byId('label-input').value)) return;
  byId('label-input').value = '';
  const id = editingTask;
  byId('form-error').textContent = '';
  const body = { title, description: String(data.get('description')), priority: String(data.get('priority')), labels: formLabels, assignees: data.getAll('assignee'), due: data.get('due') || null,
    dueTime: data.get('due') && data.get('dueTime') || null };
  if (id === null) {
    if (!queueTypedInputs()) return;
    const queue = [
      ...pending.links.map(link => ({ kind: 'enlace', label: link.title, path: 'links', body: { title: link.title, url: link.url } })),
      ...pending.checklist.map(item => ({ kind: 'subtarea', label: item.text, path: 'checklist', body: { text: item.text } })),
      ...pending.comments.map(comment => ({ kind: 'comentario', label: [...comment.body].slice(0, 30).join(''), path: 'comments', body: { body: comment.body } })),
    ];
    operate('/api/tasks', 'POST', body, ({ task }) => {
      tasks.push(task);
      editingTask = task.id;
      saving = true;
      const session = generation;
      queueMicrotask(() => saveQueued(task, queue, session));
    }, message => { byId('form-error').textContent = message; });
    return;
  }
  operate(id === null ? '/api/tasks' : `/api/tasks/${id}`, id === null ? 'POST' : 'PUT', body, ({ task }) => {
    if (id === null) tasks.push(task);
    else tasks = tasks.map(item => item.id === id ? task : item);
    editor.close();
    render(task.id, id === null ? 'state' : 'edit-task');
    notice.textContent = id === null ? 'Nota agregada a Pendiente.' : 'Cambios guardados.';
  }, message => { byId('form-error').textContent = message; });
});
byId('checklist-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = byId('checklist-text').value.trim();
  if (text) mutate(`/api/tasks/${editingTask}/checklist`, 'POST', { text }, 'checklist-text');
});
byId('link-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = new FormData(event.target);
  const title = String(form.get('title')).trim();
  const url = String(form.get('url')).trim();
  if (!validLink(title, url)) {
    byId('link-error').textContent = linkHint;
    return;
  }
  mutate(`/api/tasks/${editingTask}/links`, 'POST', { title, url }, 'link-title');
});
byId('comment-form').addEventListener('submit', event => {
  event.preventDefault();
  const body = byId('comment-body-input').value.trim();
  if (body) mutate(`/api/tasks/${editingTask}/comments`, 'POST', { body }, 'comment-body-input');
});

function showView(view) {
  taskDrag.cancel({ focus: false });
  for (const [section, button] of [['home', 'home'], ['task', 'tasks'], ['calendar', 'calendar'], ['directory', 'directory'], ['settings', 'settings']]) {
    byId(`${section}-view`).hidden = view !== section;
    byId(`show-${button}`).setAttribute('aria-pressed', String(view === section));
  }
}

function syncCategories(names) {
  const count = Object.keys(categories).length;
  for (const select of [categoryFilter, categoryField]) {
    const fixed = [...select.options].slice(0, count + (select === categoryFilter ? 1 : 0));
    fillOptions(select, fixed, names.map(name => option(name, name)));
  }
}

function resourceTitle(resource) {
  if (!resource.url) return element('strong', resource.name);
  const link = element('a', resource.name);
  link.href = resource.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const rowIcons = {
  drive: ['M3 7V5h7l2 2h9v13H3z'],
  contact: ['M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20v-2a6 6 0 0 1 12 0v2M17 5a3 3 0 0 1 0 6M19 14a5 5 0 0 1 2 4v2'],
  social: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18', 'M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9'],
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  open: ['M5 12h14m-6-6 6 6-6 6'],
  external: ['M7 17 17 7M9 7h8v8'],
  doc: ['M6 3h8l4 4v14H6z', 'M14 3v4h4M9 12h6M9 16h6'],
  sheet: ['M5 3h14v18H5z', 'M5 9h14M5 15h14M11 9v12'],
  slides: ['M4 5h16v11H4z', 'M12 16v4M8 20h8'],
};

// File type of a Drive link, derived from its URL only.
const fileTypes = [
  { test: (host, path) => host === 'docs.google.com' && path.startsWith('/document'), icon: 'doc', label: 'Documento' },
  { test: (host, path) => host === 'docs.google.com' && path.startsWith('/spreadsheets'), icon: 'sheet', label: 'Hoja de cálculo' },
  { test: (host, path) => host === 'docs.google.com' && path.startsWith('/presentation'), icon: 'slides', label: 'Presentación' },
  { test: (host, path) => host === 'drive.google.com' && path.startsWith('/drive/folders'), icon: 'drive', label: 'Carpeta' },
];

function fileInfo(url) {
  let host = '';
  let path = '';
  try {
    ({ hostname: host, pathname: path } = new URL(url));
  } catch {
    // The server only stores valid HTTPS links; anything else is shown as a plain link.
  }
  const type = fileTypes.find(candidate => candidate.test(host, path)) ?? { icon: 'link', label: 'Enlace' };
  return { icon: type.icon, label: type.label, host };
}

function rowIcon(kind, className) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.65');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const d of rowIcons[kind] ?? rowIcons.link) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

// One whole clickable row: type icon, name, one-line description, "open" arrow.
function resourceRow(resource) {
  const external = Boolean(resource.url);
  const row = element(external ? 'a' : 'button', undefined, 'resource-row');
  if (external) {
    row.href = resource.url;
    row.target = '_blank';
    row.rel = 'noopener noreferrer';
  } else {
    row.type = 'button';
    row.addEventListener('click', () => openDirectory(resource.category));
  }
  const text = element('span', undefined, 'resource-row-text');
  text.append(element('strong', resource.name), element('small', resource.description));
  row.append(rowIcon(resource.category, 'resource-row-icon'), text, rowIcon('open', 'resource-row-arrow'));
  return row;
}

// A Drive document on Inicio: file-type tile, name, "<type> · <host>" and an external-link arrow.
function fileRow(resource) {
  const { icon, label, host } = fileInfo(resource.url);
  const row = element('a', undefined, 'resource-row file-row');
  row.href = resource.url;
  row.target = '_blank';
  row.rel = 'noopener noreferrer';
  const tile = element('span', undefined, 'file-tile');
  tile.append(rowIcon(icon, 'file-tile-icon'));
  const text = element('span', undefined, 'resource-row-text');
  text.append(element('strong', resource.name), element('small', host ? `${label} · ${host}` : label));
  row.append(tile, text, rowIcon('external', 'resource-row-arrow'), element('span', ' (se abre en otra pestaña)', 'visually-hidden'));
  return row;
}

function renderHome() {
  const active = resources.filter(resource => !resource.archived);
  const links = active.filter(resource => resource.category === 'drive' && resource.url).slice(0, 3);
  const personal = active.filter(resource => favorites.has(resource.id));
  const shortcut = resource => {
    const item = element('li');
    item.append(resourceRow(resource));
    return item;
  };
  byId('home-links').replaceChildren(...links.map(resource => {
    const item = element('li');
    item.append(fileRow(resource));
    return item;
  }));
  byId('home-status').textContent = links.length ? '' : 'Todavía no hay documentos de Drive.';
  byId('home-favorites').replaceChildren(...personal.map(shortcut));
  byId('favorites-status').textContent = personal.length ? '' : 'Marca un recurso como favorito en el directorio para verlo aquí. Solo tú verás tu selección.';
}

function resourceActions(resource) {
  const actions = element('div', undefined, 'actions');
  function button(action, label, onClick) {
    const node = element('button', label);
    node.type = 'button';
    node.id = `${action}-resource-${resource.id}`;
    node.disabled = busy;
    node.setAttribute('aria-label', `${label}: ${resource.name}`);
    node.addEventListener('click', onClick);
    actions.append(node);
    return node;
  }
  if (!resource.archived) {
    const selected = favorites.has(resource.id);
    const toggle = button('favorite', 'Favorito', () => {
      saveDirectory(`/api/resources/${resource.id}/favorite`, 'PUT', { favorite: !selected }, () => {
        notice.textContent = selected ? 'Recurso quitado de tus favoritos.' : 'Recurso añadido a tus favoritos.';
        return toggle.id;
      });
    });
    toggle.setAttribute('aria-pressed', String(selected));
    button('edit', 'Editar', () => openResource(resource));
  }
  const archived = !resource.archived;
  button('archive', archived ? 'Archivar' : 'Restaurar', () => {
    saveDirectory(`/api/resources/${resource.id}/archive`, 'PUT', { archived }, () => {
      notice.textContent = archived ? 'Recurso archivado para el equipo.' : 'Recurso restaurado para el equipo.';
      return 'toggle-archived-resources';
    });
  });
  return actions;
}

function applyArchivedResources() {
  const toggle = byId('toggle-archived-resources');
  toggle.textContent = archivedResources ? 'Volver al directorio' : 'Ver archivados';
  toggle.setAttribute('aria-pressed', String(archivedResources));
  resourceView.disabled = archivedResources;
  syncDirectoryFilters();
}

function renderDirectory() {
  syncDirectoryFilters();
  const query = byId('resource-search').value.trim().toLocaleLowerCase('es');
  const category = categoryFilter.value;
  const archived = archivedResources;
  const personal = !archived && resourceView.value === 'favorites';
  const visible = resources.filter(resource => resource.archived === archived &&
    (!personal || favorites.has(resource.id)) && (!category || resource.category === category) &&
    [resource.name, resource.description].some(value => value.toLocaleLowerCase('es').includes(query)));
  byId('resources').replaceChildren(...visible.map(resource => {
    const row = element('li');
    const text = element('div');
    const title = element('h3');
    title.append(resourceTitle(resource));
    const label = Object.hasOwn(categories, resource.category) ? categories[resource.category] : resource.category;
    text.append(element('small', label), title, element('p', resource.description));
    row.append(text, resourceActions(resource));
    return row;
  }));
  if (!directoryLoaded) return;
  let status = visible.length === 1 ? '1 recurso' : `${visible.length} recursos`;
  if (!visible.length) {
    if (query || category) status = 'No hay coincidencias. Cambia la búsqueda o la categoría.';
    else if (archived) status = 'No hay recursos archivados.';
    else if (personal) status = 'Elige Activos y marca un recurso como favorito.';
    else status = 'No hay recursos activos. Agrega uno o revisa los archivados.';
  }
  byId('directory-status').textContent = status;
}

function openResource(resource) {
  if (busy) return;
  editingResource = resource?.id ?? null;
  resourceForm.reset();
  byId('resource-error').textContent = '';
  byId('resource-editor-title').textContent = resource ? 'Editar recurso' : 'Agregar recurso';
  if (resource) for (const key of ['name', 'category', 'description', 'url']) {
    resourceForm.elements.namedItem(key).value = resource[key] ?? '';
  }
  resourceEditor.showModal();
}

function applyDirectory(data) {
  resources = data.resources;
  favorites = new Set(data.favorites);
  syncCategories(data.categories);
  directoryLoaded = true;
  renderDirectory();
  renderHome();
}

function refreshDirectory(focusId) {
  directoryRevision++;
  byId('directory-status').textContent = 'Cargando directorio…';
  byId('home-status').textContent = 'Cargando enlaces…';
  byId('favorites-status').textContent = 'Cargando favoritos…';
  operate('/api/directory', 'GET', undefined, data => {
    applyDirectory(data);
    if (focusId) (byId(focusId) || byId('toggle-archived-resources')).focus();
  }, () => {
    byId('directory-status').textContent = 'No se pudo cargar el directorio. Pulsa Actualizar directorio para reintentar.';
    byId('home-status').textContent = 'No se pudieron actualizar los enlaces. Puedes reintentar desde el directorio.';
    byId('favorites-status').textContent = 'No se pudieron actualizar tus favoritos.';
  });
}

// Wait for operate to release its busy guard before starting the follow-up GET.
async function saveDirectory(path, method, body, onSaved, errorTarget = notice) {
  const session = generation;
  let saved = false;
  let focusId;
  await operate(path, method, body, data => {
    saved = true;
    focusId = onSaved(data);
  }, (_, status) => {
    errorTarget.textContent = status === 400 || status === 409
      ? 'No se pudo guardar. Revisa los datos y comprueba que el nombre no esté repetido.'
      : 'No se pudo confirmar el cambio. Actualiza el directorio antes de reintentar.';
  });
  if (session === generation && saved) refreshDirectory(focusId);
}

function openDirectory(category) {
  showView('directory');
  if (category !== undefined) {
    byId('resource-search').value = '';
    categoryFilter.value = category;
    resourceView.value = '';
  }
  archivedResources = false;
  applyArchivedResources();
  if (directoryLoaded) renderDirectory();
  refreshDirectory();
}

const socialTemplate = byId('nx5-social-template');
for (const mount of document.querySelectorAll('[data-nx5-social]')) {
  mount.append(socialTemplate.content.cloneNode(true));
}

byId('show-home').addEventListener('click', () => showView('home'));
byId('show-tasks').addEventListener('click', () => showView('task'));
function openCalendar() {
  showView('calendar');
  calendar.refresh();
}
byId('show-calendar').addEventListener('click', openCalendar);

function followNotification() {
  if (!credential || byId('team').hidden) return;
  const hash = window.location?.hash;
  if (hash === '#calendar') openCalendar();
  else if (hash === '#tasks') showView('task');
  else return;
  // Consume the destination so another click on the same section fires hashchange.
  window.history?.replaceState(null, '', window.location.pathname + window.location.search);
}
window.addEventListener?.('hashchange', followNotification);
byId('show-directory').addEventListener('click', () => openDirectory());
byId('show-settings').addEventListener('click', () => { showView('settings'); loadSettings(); refreshDevice(); });
byId('home-drive').addEventListener('click', () => openDirectory('drive'));
byId('home-board').addEventListener('click', () => showView('task'));
byId('home-calendar').addEventListener('click', openCalendar);
byId('home-contacts').addEventListener('click', () => openDirectory('contact'));
byId('refresh-directory').addEventListener('click', () => refreshDirectory());
resourceView.addEventListener('change', renderDirectory);
byId('toggle-archived-resources').addEventListener('click', () => {
  if (busy) return;
  archivedResources = !archivedResources;
  applyArchivedResources();
  renderDirectory();
});
byId('category-form').addEventListener('submit', event => {
  event.preventDefault();
  const field = byId('category-name');
  const name = field.value.trim();
  const error = byId('category-error');
  error.textContent = name ? '' : 'Escribe un nombre para la categoría.';
  if (!name) return;
  saveDirectory('/api/directory/categories', 'POST', { name }, () => {
    field.value = '';
    byId('category-details').open = false;
    notice.textContent = 'Categoría creada. Ya puedes usarla al agregar o editar recursos.';
    return 'add-resource';
  }, error);
});
byId('resource-search').addEventListener('input', renderDirectory);
byId('resource-filter').addEventListener('change', renderDirectory);
byId('add-resource').addEventListener('click', () => openResource());
byId('cancel-resource').addEventListener('click', () => resourceEditor.close());
resourceEditor.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
resourceForm.addEventListener('submit', event => {
  event.preventDefault();
  const { name, category, description, url } = Object.fromEntries(new FormData(resourceForm));
  if (!name.trim() || !description.trim() || ((url.trim() || category !== 'contact') && !/^https:\/\//i.test(url.trim()))) {
    byId('resource-error').textContent = 'Completa el nombre y la descripción. Usa un enlace HTTPS (opcional para contactos).';
    return;
  }
  const id = editingResource;
  byId('resource-error').textContent = '';
  saveDirectory(id === null ? '/api/resources' : `/api/resources/${id}`, id === null ? 'POST' : 'PUT',
    { name, category, description, url: url.trim() || null }, ({ resource }) => {
      resourceEditor.close();
      notice.textContent = 'Recurso guardado.';
      return resource ? `edit-resource-${resource.id}` : 'add-resource';
    }, byId('resource-error'));
});

// ---- Live updates: the event stream keeps the board, the open task, the calendar and the directory current. ----

async function silentGet(path) {
  const session = generation;
  try {
    const response = await fetch(path, { headers: { Authorization: `Bearer ${credential}` } });
    if (session !== generation) return null;
    if (response.status === 401) { signOut(sessionLost); return null; }
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** Authenticated request for calendar, settings and push subscriptions; null when the session ended meanwhile. */
async function api(path, method = 'GET', body) {
  const session = generation;
  const response = await fetch(path, { method, headers: { Authorization: `Bearer ${credential}`, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  if (session !== generation) return null;
  if (response.status === 401) { signOut(sessionLost); return null; }
  return response;
}

function showToast(text) {
  const item = element('p', text, 'live-notice');
  toastBox.append(item);
  while (toastBox.children.length > 3) toastBox.firstElementChild.remove();
  setTimeout(() => item.remove(), 5000);
}

function setLiveStatus(status) {
  const indicator = byId('live-status');
  // Only a lost connection is worth showing; a healthy one stays silent.
  indicator.hidden = status === 'live';
  indicator.dataset.state = status;
  byId('live-text').textContent = 'Reconectando…';
}

/** Field values of the open task form, to tell whether the person has typed anything since it was filled. */
function formState() {
  const data = new FormData(entry);
  return JSON.stringify([data.get('title'), data.get('description'), data.get('priority'), data.get('due'), data.get('dueTime'), formLabels, data.getAll('assignee')]);
}
const typedExtras = () => ['label-input', 'link-title', 'link-url', 'checklist-text', 'comment-body-input'].map(id => byId(id).value).join('');
const formDirty = () => formState() !== baseline || typedExtras() !== '';

/** Refill the open task dialog from fresh detail without touching what is already identical (keeps caret and focus). */
function fillDialog(data) {
  const task = data.task;
  const focusId = editor.contains(document.activeElement) ? document.activeElement.id : '';
  detail = data;
  for (const key of taskFields) {
    const field = entry.elements.namedItem(key);
    const value = task[key] ?? '';
    if (field.value !== value) field.value = value;
  }
  syncDueTime();
  formLabels = [...task.labels];
  renderFormLabels();
  const checked = [...entry.querySelectorAll('input[name=assignee]:checked')].map(box => box.value).sort().join();
  if (checked !== [...task.assignees].sort().join()) renderAssigneeOptions(task.assignees);
  byId('legacy-owner').hidden = !task.legacyOwner;
  if (task.legacyOwner) byId('legacy-owner').textContent = `Responsable anterior (solo lectura): ${task.legacyOwner}`;
  renderDetail(detail, detailContext);
  baseline = formState();
  conflictBar.hidden = true;
  if (focusId && document.activeElement?.id !== focusId) byId(focusId)?.focus({ preventScroll: true });
}

function closeDeleted() {
  if (editor.open) editor.close();
  notice.textContent = 'Otra persona ha eliminado la tarea que tenías abierta. Se ha cerrado el cuadro.';
}

/** Bring the open task dialog up to date. With unsaved edits it only offers a reload (never overwrites typed text). */
async function reloadDialog(id, { byOther, force = false }) {
  if (editingTask !== id || !editor.open) return;
  if (!force && formDirty()) { if (byOther) conflictBar.hidden = false; return; }
  const session = generation;
  const data = await silentGet(`/api/tasks/${id}`);
  if (session !== generation || editingTask !== id || !editor.open) return;
  if (!data) { if (!tasks.some(task => task.id === id)) closeDeleted(); return; }
  if (!force && formDirty()) { if (byOther) conflictBar.hidden = false; return; }
  fillDialog(data);
}
conflictBar.querySelector('button').addEventListener('click', () => { if (editingTask !== null) reloadDialog(editingTask, { byOther: true, force: true }); });

const userBusy = () => busy || saving || taskDrag.active();

function queueRefresh(kind, taskId, byOther = true) {
  if (kind === 'tasks') {
    dirtyTasks = true;
    if (taskId != null) touched.set(taskId, touched.get(taskId) || byOther);
  } else if (kind === 'calendar') dirtyCalendar = true;
  else dirtyResources = true;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(flushRefresh, 300);
}

/** Debounced refetch. While the person is busy, dragging or has a card picked it waits and retries without touching the DOM. */
async function flushRefresh() {
  refreshTimer = null;
  if (!credential || (!dirtyTasks && !dirtyResources && !dirtyCalendar)) return;
  if (userBusy() || refreshing) { refreshTimer = setTimeout(flushRefresh, 500); return; }
  refreshing = true;
  const session = generation;
  let retry = 0;
  try {
    if (dirtyCalendar) {
      dirtyCalendar = false;
      if (!calendarView.hidden) calendar.refresh();
      loadHomeEvents();
    }
    if (dirtyTasks) {
      const ids = new Map(touched);
      dirtyTasks = false;
      touched.clear();
      const data = await silentGet('/api/tasks');
      if (session !== generation) return;
      if (!data || userBusy()) {
        dirtyTasks = true;
        for (const [id, byOther] of ids) touched.set(id, touched.get(id) || byOther);
        retry = data ? 500 : 3000;
      } else {
        const focusId = board.contains(document.activeElement) || byId('archived-list').contains(document.activeElement) ? document.activeElement.id : '';
        tasks = data.tasks;
        render();
        if (focusId) byId(focusId)?.focus({ preventScroll: true });
        if (editingTask !== null && editor.open) {
          if (!tasks.some(task => task.id === editingTask)) closeDeleted();
          else if (ids.has(editingTask)) await reloadDialog(editingTask, { byOther: ids.get(editingTask) });
        }
      }
    }
    if (dirtyResources && session === generation) {
      dirtyResources = false;
      const revision = directoryRevision;
      const data = await silentGet('/api/directory');
      if (session !== generation) return;
      if (data && !userBusy() && revision === directoryRevision) {
        applyDirectory(data);
      } else {
        dirtyResources = true;
        retry = retry || (data ? 500 : 3000);
      }
    }
  } finally {
    refreshing = false;
    if (session === generation && (dirtyTasks || dirtyResources || dirtyCalendar)) refreshTimer = setTimeout(flushRefresh, retry || 300);
  }
}

function handleLiveEvent(name, data, { reconnected }) {
  if (name === 'ready') {
    if (data.me) me = data.me;
    // Changes made while the stream was down are not replayed: refetch everything.
    if (reconnected) {
      queueRefresh('tasks', editingTask);
      if (directoryLoaded) queueRefresh('resources');
      if (!calendarView.hidden) queueRefresh('calendar');
    }
    return;
  }
  if (shouldNotify(data, me)) showToast(describeChange(data, members, me));
  if (data.scope === 'tasks') {
    if (data.action === 'deleted' && data.taskId === editingTask && editor.open && !saving) closeDeleted();
    queueRefresh('tasks', data.taskId, data.actor !== me);
  } else if (data.scope === 'resources' && directoryLoaded) queueRefresh('resources');
  else if (data.scope === 'calendar' && !calendarView.hidden) queueRefresh('calendar');
}

function startLive() {
  live?.stop();
  const session = generation;
  const expire = () => {
    if (session === generation) signOut('Tu sesión ha caducado. Vuelve a entrar con Google.');
  };
  live = createLiveConnection({
    getToken: () => session === generation ? credential : '',
    onStatus: status => { if (session === generation) setLiveStatus(status); },
    onEvent: (...args) => { if (session === generation) handleLiveEvent(...args); },
    onUnauthorized: expire,
    onExpired: expire,
  });
  live.start();
}

// ---- Ajustes: notification preferences and this device's push subscription. ----

const notifyKeys = ['created', 'moved', 'edited', 'assigned', 'commented', 'checklist', 'links', 'archive', 'directory'];
const notifySwitches = notifyKeys.map(key => byId(`notify-${key}`));
const notifyStatus = byId('notify-status');
let vapidKey = '';
let confirmedEndpoint = '';
let savedSettings = null;
let settingsBusy = false;
const calendarAlert = byId('notify-calendar');
const eventMinutes = byId('notify-eventMinutes');
const taskMinutes = byId('notify-taskMinutes');
const notifyControls = [...notifySwitches, calendarAlert, eventMinutes, taskMinutes];
for (const select of [eventMinutes, taskMinutes]) {
  const choices = [[0, 'Sin recordatorio'], [5, '5 minutos'], [10, '10 minutos'], [15, '15 minutos'],
    [30, '30 minutos'], [60, '1 hora'], [120, '2 horas'], [1440, '1 día']];
  fillOptions(select, [], choices.map(([minutes, text]) => option(String(minutes), text)));
}

function displaySettings({ types, alerts }) {
  notifyKeys.forEach((key, index) => { notifySwitches[index].checked = Boolean(types[key]); });
  calendarAlert.checked = Boolean(alerts?.calendar);
  eventMinutes.value = String(alerts?.eventMinutes ?? 0);
  taskMinutes.value = String(alerts?.taskMinutes ?? 0);
}

function setSettingsStatus(node, text, state = '') {
  node.textContent = text;
  node.dataset.state = state;
}

function resetSettings() {
  vapidKey = '';
  confirmedEndpoint = '';
  savedSettings = null;
  settingsBusy = false;
  displaySettings({ types: {} });
  for (const control of notifyControls) control.disabled = true;
  byId('device-enable').disabled = byId('device-disable').disabled = false;
  setSettingsStatus(notifyStatus, '');
  setSettingsStatus(byId('device-status'), 'Comprobando…');
  byId('device-help').textContent = '';
  byId('device-enable').hidden = true;
  byId('device-disable').hidden = true;
}

async function loadSettings() {
  if (settingsBusy) return;
  settingsBusy = true;
  const session = generation;
  for (const control of notifyControls) control.disabled = true;
  setSettingsStatus(notifyStatus, 'Cargando tus avisos…');
  try {
    const response = await api('/api/settings/notifications');
    if (!response || session !== generation) return;
    if (!response.ok) throw new Error('settings');
    const data = await response.json();
    if (session !== generation) return;
    vapidKey = data.publicKey ?? '';
    displaySettings(data);
    savedSettings = data;
    for (const control of notifyControls) control.disabled = false;
    setSettingsStatus(notifyStatus, '');
  } catch {
    if (session === generation) setSettingsStatus(notifyStatus, 'No se pudieron cargar tus avisos. Vuelve a abrir Ajustes para reintentar.', 'error');
  } finally {
    if (session === generation) settingsBusy = false;
  }
}

byId('notify-form').addEventListener('change', async event => {
  if (!notifyControls.includes(event.target) || !credential || !savedSettings || settingsBusy) return;
  settingsBusy = true;
  const alerts = { calendar: calendarAlert.checked, eventMinutes: Number(eventMinutes.value), taskMinutes: Number(taskMinutes.value) };
  const types = Object.fromEntries(notifyKeys.map((key, index) => [key, notifySwitches[index].checked]));
  const session = generation;
  for (const item of notifyControls) item.disabled = true;
  setSettingsStatus(notifyStatus, 'Guardando…');
  try {
    const response = await api('/api/settings/notifications', 'PUT', { types, alerts });
    if (!response || session !== generation) return;
    if (!response.ok) throw new Error('settings');
    const data = await response.json();
    if (session !== generation) return;
    displaySettings(data);
    savedSettings = data;
    setSettingsStatus(notifyStatus, 'Guardado.', 'ok');
  } catch {
    if (session !== generation) return;
    displaySettings(savedSettings);
    setSettingsStatus(notifyStatus, 'No se pudo guardar el cambio. Inténtalo de nuevo.', 'error');
  } finally {
    if (session === generation) {
      settingsBusy = false;
      for (const item of notifyControls) item.disabled = false;
    }
  }
});

function isPhone() {
  const ua = navigator.userAgent ?? '';
  return !/\b(iPad|Tablet)\b/i.test(ua) && /\b(iPhone|iPod)\b|\bAndroid\b.*\bMobile\b/i.test(ua);
}

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const currentSubscription = async () => { const registration = await navigator.serviceWorker.getRegistration('/'); return registration ? registration.pushManager.getSubscription() : null; };

async function refreshDevice(message = '') {
  const status = byId('device-status');
  const help = byId('device-help');
  const enable = byId('device-enable');
  const disable = byId('device-disable');
  enable.hidden = disable.hidden = true;
  help.textContent = message;
  const session = generation;
  if (!isPhone()) {
    setSettingsStatus(status, 'Las notificaciones solo se activan desde un móvil.');
    help.textContent = 'Puedes ajustar aquí tus preferencias. Abre Ajustes en tu teléfono para activar los avisos.';
  } else if (window.isSecureContext === false) {
    setSettingsStatus(status, 'Este navegador no admite notificaciones en una conexión sin HTTPS.', 'error');
    help.textContent = message || 'Abre el panel desde localhost o desde una dirección HTTPS.';
  } else if (!pushSupported()) {
    setSettingsStatus(status, 'Este navegador no admite notificaciones.', 'error');
    help.textContent = message || 'Prueba con una versión reciente de Chrome, Edge, Firefox o Safari. En iPhone, añade primero el panel a la pantalla de inicio y ábrelo desde ahí.';
  } else if (Notification.permission === 'denied') {
    setSettingsStatus(status, 'Bloqueadas por el navegador.', 'error');
    help.textContent = message || 'Para desbloquearlas, pulsa el candado junto a la dirección, abre «Permisos» (o «Configuración del sitio»), permite las notificaciones y recarga la página.';
  } else {
    let subscription = null;
    try { subscription = await currentSubscription(); } catch { /* Treated as not subscribed. */ }
    if (session !== generation) return;
    const confirmed = Boolean(confirmedEndpoint && subscription?.endpoint === confirmedEndpoint);
    disable.hidden = !subscription;
    enable.hidden = confirmed;
    enable.textContent = subscription ? 'Confirmar en este móvil' : 'Activar notificaciones en este dispositivo';
    if (confirmed) setSettingsStatus(status, 'Activadas en este dispositivo.', 'ok');
    else setSettingsStatus(status, subscription ? 'Hay una suscripción en este móvil. Confírmala para tu cuenta.' : 'Desactivadas en este dispositivo.');
  }
}

byId('device-enable').addEventListener('click', async () => {
  if (!credential || !isPhone() || !pushSupported()) return;
  const session = generation;
  const buttons = [byId('device-enable'), byId('device-disable')];
  for (const button of buttons) button.disabled = true;
  setSettingsStatus(byId('device-status'), 'Activando…');
  let message = '';
  try {
    // Ask first, straight from the tap: some browsers only show the prompt during the user gesture.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') message = permission === 'denied' ? '' : 'No has dado permiso, así que no se han activado.';
    else {
      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      if (session !== generation) return;
      if (!vapidKey) await loadSettings();
      if (session !== generation) return;
      if (!vapidKey) throw new Error('No key');
      let subscription = await registration.pushManager.getSubscription();
      try {
        subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidKey) });
      } catch {
        throw Object.assign(new Error('subscribe'), { step: 'subscribe' });
      }
      if (session !== generation) return;
      const { endpoint, keys } = subscription.toJSON();
      const response = await api('/api/push/subscriptions', 'POST', { endpoint, mobile: true, keys: { p256dh: keys?.p256dh, auth: keys?.auth } });
      if (!response || session !== generation) return;
      if (!response.ok) { await subscription.unsubscribe().catch(() => {}); throw new Error('save'); }
      confirmedEndpoint = endpoint;
    }
  } catch (error) {
    message = error?.step === 'subscribe' ? 'El servicio de notificaciones del navegador no ha respondido. Comprueba tu conexión e inténtalo de nuevo.' : 'No se pudieron activar las notificaciones en este dispositivo. Inténtalo de nuevo.';
  }
  if (session !== generation) return;
  for (const button of buttons) button.disabled = false;
  if (credential) await refreshDevice(message);
});

byId('device-disable').addEventListener('click', async () => {
  if (!credential) return;
  const session = generation;
  const buttons = [byId('device-enable'), byId('device-disable')];
  for (const button of buttons) button.disabled = true;
  setSettingsStatus(byId('device-status'), 'Desactivando…');
  let message = '';
  try {
    const subscription = await currentSubscription();
    if (session !== generation) return;
    if (subscription) {
      const response = await api('/api/push/subscriptions', 'DELETE', { endpoint: subscription.endpoint });
      if (!response || session !== generation) return;
      confirmedEndpoint = '';
      await subscription.unsubscribe();
      if (!response.ok) message = 'Se ha desactivado en este dispositivo, pero el panel no ha confirmado la baja.';
    }
  } catch {
    message = 'No se pudieron desactivar las notificaciones. Inténtalo de nuevo.';
  }
  if (session !== generation) return;
  for (const button of buttons) button.disabled = false;
  if (credential) await refreshDevice(message);
});

/** Best effort, with the token of the session that is ending: tell the panel and the browser to drop this device. */
async function unsubscribeDevice(token) {
  try {
    if (!pushSupported()) return;
    const subscription = await currentSubscription();
    if (!subscription) return;
    const endpoint = subscription.endpoint;
    await fetch('/api/push/subscriptions', { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint }) }).catch(() => {});
    await subscription.unsubscribe();
  } catch {
    // Nothing else to do: the member is already signed out.
  }
}
resetSettings();

async function openPanel(session, fallback) {
  // A fresh cookie may have been blocked. Retry only once, using the interactive ID.
  let rejected = false;
  await refresh(fallback ? () => { rejected = true; } : undefined);
  if (session !== generation) return;
  if (rejected) {
    credential = fallback;
    await refresh();
    if (session !== generation) return;
  }
  if (byId('team').hidden) {
    // Network failure is not revocation. Keep a previously saved handle for reload.
    credential = '';
    notice.textContent = 'No se pudo conectar al tablón. Recarga para reintentar.';
    return showLogin();
  }
  if (isHandle(credential) && fallback) {
    try { storage.setItem(storageKey, credential); } catch { storage = null; }
  }
  startLive();
  await loadMembers();
  if (session !== generation) return;
  followNotification();
  refreshDirectory();
  loadHomeEvents();
}

async function enterWithGoogle(token) {
  const session = ++generation;
  forgetHandle();
  let handle;
  if (storage) {
    try {
      const response = await sessionRequest('POST', token);
      if (response.status === 201) handle = (await response.json()).handle;
    } catch {
      // The direct Bearer path still verifies the Google credential on the server.
    }
  }
  if (session !== generation) return;
  credential = isHandle(handle) ? handle : token;
  await openPanel(session, isHandle(handle) ? token : undefined);
}

let clientId;
async function showLogin() {
  const session = generation;
  try {
    if (!clientId) {
      const response = await fetch('/config.json');
      if (!response.ok) throw new Error('Missing configuration');
      const { clientId: id } = await response.json();
      await new Promise((resolve, reject) => {
        const script = element('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.addEventListener('load', resolve, { once: true });
        script.addEventListener('error', reject, { once: true });
        document.head.append(script);
      });
      clientId = id;
    }
    if (session !== generation) return;
    google.accounts.id.initialize({ client_id: clientId, callback(result) {
      if (session !== generation || busy || credential || !result.credential || typeof result.credential !== 'string' || isHandle(result.credential)) return;
      enterWithGoogle(result.credential);
    } });
    byId('google-button').replaceChildren();
    const buttonWidth = Math.min(320, byId('google-button').clientWidth || 320);
    // Google's button is rendered invisible over our own face (.google-signin-face) and still takes the click.
    google.accounts.id.renderButton(byId('google-button'), { theme: 'outline', size: 'large', text: 'signin_with', width: buttonWidth });
    byId('google-button').closest('.google-signin').classList.add('ready');
  } catch {
    if (session === generation) notice.textContent = 'No se pudo cargar el acceso con Google. Recarga para reintentar.';
  }
}

if (isHandle(savedHandle)) {
  credential = savedHandle;
  await openPanel(++generation);
} else {
  await showLogin();
}
