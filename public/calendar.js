import { element, memberName, plural } from './task-detail.js';
import { bindFilterToggle, renderFilterChips, syncFilterButton } from './filter-bar.js';
import { calendarDays, googleUrl, localInput, occurrences, shiftPeriod } from './calendar-dates.js';

const types = ['Entrenamientos y scrims', 'Partidos y torneos', 'Reuniones', 'Contenido y redes', 'Otros eventos'];
const views = [['month', 'Mes'], ['week', 'Semana'], ['agenda', 'Agenda de próximos eventos']];
const dayOf = date => localInput(date).slice(0, 10);
const today = () => dayOf(new Date());
const formatDay = new Intl.DateTimeFormat('es', { dateStyle: 'full', timeZone: 'UTC' });
const formatMonth = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('es', { timeStyle: 'short' });
const stamp = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' });

function button(label, click, style) {
  const node = element('button', label, style);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function field(label, control) {
  const node = element('label', label);
  node.append(control);
  return node;
}

function input(type, value = '') {
  return Object.assign(element('input'), { type, value, required: type !== 'checkbox' });
}

function categoryMarks(entries) {
  const marks = element('span', undefined, 'cal-marks');
  const labels = [...new Set(entries.map(event => event.type))];
  marks.title = labels.join(', ');
  marks.setAttribute('aria-hidden', 'true');
  for (const label of labels) {
    const dot = element('span');
    dot.dataset.category = label;
    marks.append(dot);
  }
  return marks;
}

function calendarFilters(render) {
  const bar = element('div', undefined, 'cal-filters filter-bar');
  bar.setAttribute('role', 'search');
  bar.setAttribute('aria-label', 'Filtrar eventos');
  const row = element('div', undefined, 'filter-row');
  const fields = element('div', undefined, 'cal-fields filter-fields filter-panel');
  fields.id = 'cal-filter-fields';
  const toggle = button('Filtros', () => {}, 'filters-toggle');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', fields.id);
  const panel = bindFilterToggle(bar, toggle);
  const chips = element('div', undefined, 'filter-chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Filtros activos');
  const search = input('search');
  const searchField = field('Buscar por título', search);
  searchField.className = 'filter-search';
  search.placeholder = 'Buscar por título…';
  row.append(searchField, toggle);
  const person = element('select');
  const mine = input('checkbox');
  const from = input('date');
  const to = input('date');
  from.max = to.max = '9999-12-31';
  for (const control of [search, person, mine, from, to]) {
    control.required = false;
    control.addEventListener('input', render);
  }
  fields.append(field('Participante', person), field('Desde', from), field('Hasta', to), field('Solo mis eventos', mine));

  let category = '';
  const categories = element('div', undefined, 'actions cal-categories');
  categories.setAttribute('role', 'group');
  categories.setAttribute('aria-label', 'Categoría');
  for (const label of types) {
    const choice = button(label, () => {
      select(category === label ? '' : label);
      render();
    });
    choice.dataset.category = label;
    categories.append(choice);
  }
  fields.append(categories);
  bar.append(row, fields, chips);

  function select(value) {
    category = value;
    for (const choice of categories.children) {
      choice.setAttribute('aria-pressed', String(choice.dataset.category === category));
    }
  }

  function clear() {
    search.value = person.value = from.value = to.value = '';
    mine.checked = false;
    select('');
    sync();
  }

  const dayLabel = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  function sync() {
    const list = [];
    const add = (label, panel, undo) => list.push({ label, panel, clear: undo });
    if (search.value.trim()) add(`Búsqueda: «${search.value.trim()}»`, false, () => { search.value = ''; });
    if (category) add(`Categoría: ${category}`, true, () => select(''));
    if (person.value) {
      const chosen = Array.from(person.options).find(item => item.value === person.value);
      add(`Participante: ${chosen?.textContent || person.value}`, true, () => { person.value = ''; });
    }
    if (mine.checked) add('Solo mis eventos', true, () => { mine.checked = false; });
    if (from.value) add(`Desde ${dayLabel.format(new Date(from.value))}`, true, () => { from.value = ''; });
    if (to.value) add(`Hasta ${dayLabel.format(new Date(to.value))}`, true, () => { to.value = ''; });
    syncFilterButton(toggle, list);
    renderFilterChips(chips, list, { clear: render, focus: () => toggle.focus() });
  }

  function updatePeople(team, events) {
    const selected = person.value;
    const emails = new Set(team.map(member => member.email));
    for (const event of events) for (const email of event.participants) emails.add(email);
    if (selected) emails.add(selected);
    person.replaceChildren(Object.assign(element('option', 'Todos'), { value: '' }));
    for (const email of emails) {
      person.append(Object.assign(element('option', memberName(email, team)), { value: email }));
    }
    person.value = selected;
  }

  function criteria(me) {
    const query = search.value.trim().toLowerCase();
    const active = Boolean(query || category || person.value || mine.checked || from.value || to.value);
    const invalid = from.value && to.value && from.value > to.value;
    sync();
    const matches = (event, day) =>
      (!query || event.title.toLowerCase().includes(query)) &&
      (!category || event.type === category) &&
      (!person.value || event.participants.includes(person.value)) &&
      (!mine.checked || event.participants.includes(me)) &&
      (!from.value || day >= from.value) && (!to.value || day <= to.value);
    return { active, invalid, matches };
  }

  clear();
  return { bar, clear, close: panel.close, criteria, updatePeople };
}

function eventRow(event, team, edit) {
  const row = element('article', undefined, 'cal-event');
  row.dataset.category = event.type;
  const start = new Date(event.start);
  const end = new Date(event.end);
  const finish = dayOf(start) === dayOf(end) ? clock.format(end) : stamp.format(end);
  const info = element('div');
  info.append(element('h4', event.title), element('p', event.type, 'cal-type'));
  if (event.participants.length) {
    info.append(element('p', `Participantes: ${event.participants.map(email => memberName(email, team)).join(', ')}`));
  }
  const link = element('a', 'Añadir a mi Google Calendar');
  Object.assign(link, { href: googleUrl(event), target: '_blank', rel: 'noopener noreferrer' });
  info.append(link);
  const change = button('Editar', () => edit(event));
  change.setAttribute('aria-label', `Editar ${event.title}`);
  row.append(element('strong', `${clock.format(start)} – ${finish}`), info, change);
  return row;
}

function monthGrid(days, cursor, groups, select) {
  const grid = element('div', undefined, 'cal-grid');
  for (const name of ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']) grid.append(element('span', name));
  const now = today();
  for (const day of days) {
    const entries = groups.get(day) ?? [];
    const count = entries.length;
    const marks = categoryMarks(entries);
    const cell = button(String(Number(day.slice(-2))), () => select(day));
    cell.dataset.day = day;
    cell.setAttribute('aria-pressed', String(day === cursor));
    cell.setAttribute('aria-label', `${formatDay.format(new Date(day))}, ${plural(count, 'evento', 'eventos')}${count ? ': ' + marks.title : ''}`);
    if (day === now) cell.setAttribute('aria-current', 'date');
    if (day.slice(0, 7) !== cursor.slice(0, 7)) cell.className = 'cal-outside';
    if (count) cell.append(element('small', count), marks);
    grid.append(cell);
  }
  return grid;
}

export function createCalendar(root, { request, members, me = () => '' }) {
  let view = 'month';
  let cursor = today();
  let events = [];
  let revision = 0;
  let session = 0;
  const panel = element('div', undefined, 'cal-panel');
  const header = element('div', undefined, 'view-heading');
  const title = element('div');
  title.append(element('h2', 'Calendario'), element('p', `Hora local · ${clock.resolvedOptions().timeZone}`));
  const add = button('Nuevo evento', () => openEditor(), 'primary');
  header.append(title, add);
  const modes = element('div', undefined, 'actions cal-modes');
  for (const [key, label] of views) {
    modes.append(button(label, () => { view = key; render(); }));
  }
  const nav = element('div', undefined, 'actions cal-nav');
  const period = element('h3');
  period.setAttribute('aria-live', 'polite');
  nav.append(period, button('Anterior', () => move(-1)), button('Hoy', () => { cursor = today(); render(); }), button('Siguiente', () => move(1)));
  const status = element('p');
  status.setAttribute('role', 'status');
  const retry = button('Reintentar', refresh);
  const content = element('div');
  const dialog = element('dialog', undefined, 'cal-editor');
  const filters = calendarFilters(render);
  const summary = element('p', undefined, 'cal-summary');
  summary.setAttribute('role', 'status');
  panel.append(header, modes, filters.bar, nav, status, retry, summary, content, dialog);

  function move(delta) {
    cursor = shiftPeriod(cursor, view, delta);
    render();
  }

  function render() {
    const activeDay = content.contains(document.activeElement) && document.activeElement.dataset.day;
    views.forEach(([key], i) => modes.children[i].setAttribute('aria-pressed', String(key === view)));
    nav.hidden = view === 'agenda';
    const groups = new Map();
    const { active, invalid, matches } = filters.criteria(me());
    const now = Date.now();
    for (const event of events) {
      if (view === 'agenda' && Date.parse(event.end) <= now) continue;
      const day = dayOf(new Date(event.start));
      if (!matches(event, day)) continue;
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(event);
    }
    content.replaceChildren();
    let visible = [...groups.keys()];
    let scope = visible;
    if (view === 'month') {
      period.textContent = formatMonth.format(new Date(cursor));
      scope = calendarDays(cursor, view);
      content.append(monthGrid(scope, cursor, groups, day => {
        cursor = day;
        render();
        content.querySelector(`[data-day="${day}"]`).focus();
      }));
      visible = [cursor];
    } else if (view === 'week') {
      scope = visible = calendarDays(cursor, view);
      const range = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeZone: 'UTC' });
      period.textContent = range.formatRange(new Date(visible[0]), new Date(visible.at(-1)));
    }
    const count = scope.reduce((sum, day) => sum + (groups.get(day)?.length ?? 0), 0);
    summary.textContent = invalid ? 'La fecha final no puede ser anterior a la inicial.'
      : active ? count ? plural(count, 'evento visible', 'eventos visibles') : 'Sin coincidencias. Prueba a limpiar los filtros.' : '';
    if (!active && !visible.length) content.append(element('p', 'No hay próximos eventos.', 'cal-empty'));
    const team = members();
    for (const day of visible) {
      const section = element('section', undefined, 'cal-day');
      const entries = groups.get(day) ?? [];
      const heading = element('h3', formatDay.format(new Date(day)));
      if (entries.length) heading.append(categoryMarks(entries));
      section.append(heading);
      if (!entries.length) section.append(element('p', active ? 'Sin coincidencias' : 'Sin eventos', 'cal-empty'));
      for (const event of entries) section.append(eventRow(event, team, openEditor));
      content.append(section);
    }
    if (activeDay && view === 'month') content.querySelector(`[data-day="${activeDay}"]`)?.focus();
  }

  async function refresh() {
    const current = ++revision;
    if (!panel.isConnected) root.replaceChildren(panel);
    retry.hidden = true;
    status.textContent = 'Cargando calendario…';
    try {
      const data = await request('/api/calendar');
      if (current !== revision) return;
      events = data.events.slice().sort((a, b) => a.start.localeCompare(b.start));
      filters.updatePeople(members(), events);
      render();
      status.textContent = '';
    } catch {
      if (current !== revision) return;
      status.textContent = 'No se pudo actualizar el calendario. Los datos pueden estar desactualizados.';
      retry.hidden = false;
    }
  }

  function reset() {
    session++;
    revision++;
    dialog.oncancel = null;
    dialog.close();
    dialog.replaceChildren();
    filters.clear();
    filters.close();
    filters.updatePeople([], []);
    summary.textContent = '';
    period.textContent = '';
    nav.hidden = true;
    for (const mode of modes.children) mode.removeAttribute('aria-pressed');
    content.replaceChildren();
    root.replaceChildren();
    events = [];
    cursor = today();
    view = 'month';
  }

  function openEditor(event) {
    const generation = session;
    const form = element('form');
    const heading = event ? 'Editar evento' : 'Nuevo evento';
    dialog.setAttribute('aria-label', heading);
    const name = input('text', event?.title);
    name.maxLength = 120;
    name.autofocus = true;
    const type = element('select');
    for (const label of types) type.append(element('option', label));
    type.value = event?.type ?? types[0];
    const day = view === 'agenda' ? today() : cursor;
    const start = input('datetime-local', event ? localInput(new Date(event.start)) : `${day}T19:00`);
    const end = input('datetime-local', event ? localInput(new Date(event.end)) : `${day}T20:00`);
    start.max = end.max = '9999-12-31T23:59';
    const times = element('div', undefined, 'cal-times');
    times.append(field('Inicio', start), field('Fin', end));
    const details = element('fieldset');
    details.append(element('legend', 'Evento'), field('Título', name), field('Categoría', type));
    const tint = () => { form.dataset.category = type.value; };
    type.addEventListener('change', tint);
    tint();
    const schedule = element('fieldset');
    schedule.append(element('legend', 'Horario local'), times);
    form.append(element('h2', heading), details, schedule);
    if (event) {
      schedule.append(element('p', 'Los cambios y la eliminación solo afectan a este evento.'));
    }
    const people = element('fieldset', undefined, 'cal-people');
    people.append(element('legend', 'Participantes (opcional)'));
    const team = members();
    const emails = new Set(team.map(member => member.email));
    for (const email of event?.participants ?? []) emails.add(email);
    const choices = [...emails].map(email => {
      const box = input('checkbox', email);
      box.checked = event?.participants.includes(email) ?? false;
      people.append(field(memberName(email, team), box));
      return box;
    });
    if (!choices.length) people.append(element('p', 'No hay miembros disponibles.'));
    const error = element('p', undefined, 'cal-error');
    error.setAttribute('role', 'alert');
    const actions = element('div', undefined, 'actions');
    const save = element('button', 'Guardar', 'primary');
    save.type = 'submit';
    if (event) actions.append(button('Eliminar', () => {
      if (window.confirm(`¿Eliminar solo el evento «${event.title}»?`)) send('DELETE');
    }, 'danger'));
    actions.append(button('Cancelar', () => dialog.close()), save);
    form.append(people, error, actions);
    dialog.replaceChildren(form);
    dialog.showModal();

    form.onsubmit = submission => {
      submission.preventDefault();
      const title = name.value.trim();
      if (!title) {
        error.textContent = 'Escribe un título.';
        name.focus();
        return;
      }
      const participants = choices.filter(box => box.checked).map(box => box.value);
      const details = { title, type: type.value, participants };
      try {
        // Keep the original instants for metadata edits, even in a repeated DST hour.
        if (event && start.value === localInput(new Date(event.start)) && end.value === localInput(new Date(event.end))) {
          send('PUT', { ...details, start: event.start, end: event.end });
        } else {
          const dates = occurrences(start.value, end.value);
          if (event) send('PUT', { ...details, ...dates[0] });
          else send('POST', { ...details, occurrences: dates });
        }
      } catch (reason) {
        error.textContent = reason.message;
      }
    };

    async function send(method, body) {
      if (save.disabled) return;
      const path = event ? `/api/calendar/${encodeURIComponent(event.id)}` : '/api/calendar';
      const controls = [...form.elements].filter(control => !control.disabled);
      for (const control of controls) control.disabled = true;
      dialog.oncancel = cancel => cancel.preventDefault();
      error.textContent = '';
      save.textContent = method === 'DELETE' ? 'Eliminando…' : 'Guardando…';
      try {
        await request(path, method, body);
      } catch (reason) {
        if (generation !== session) return;
        error.textContent = reason?.message || 'No se pudo completar la operación. Revisa los datos e inténtalo de nuevo.';
        for (const control of controls) control.disabled = false;
        save.textContent = 'Guardar';
        return;
      } finally {
        if (generation === session) dialog.oncancel = null;
      }
      if (generation !== session) return;
      dialog.close();
      if (body) cursor = start.value.slice(0, 10);
      await refresh();
    }
  }

  return { refresh, reset };
}
