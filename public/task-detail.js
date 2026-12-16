/** Presentation helpers for the richer task board. All user text goes through textContent. */
export const priorities = [['urgent', 'Urgente'], ['high', 'Alta'], ['medium', 'Media'], ['low', 'Baja']];
export const priorityNames = new Map(priorities);
const priorityMarks = { urgent: '!!!', high: '!!', medium: '!', low: '·' };
export const fieldNames = { title: 'título', description: 'descripción', priority: 'prioridad', labels: 'etiquetas', assignees: 'responsables', due: 'fecha límite', dueTime: 'hora límite' };
const stampFormat = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' });
const dayFormat = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeZone: 'UTC' });

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
export const formatDay = day => dayFormat.format(new Date(`${day}T00:00:00Z`));
export const formatStamp = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : stampFormat.format(date); };

/** Name shown for a member: the profile name, else the local part of the email. */
export function memberName(email, members) {
  const found = members.find(member => member.email === email);
  return found?.name?.trim() || String(email).split('@')[0];
}

export function avatar(email, members) {
  const name = memberName(email, members);
  const node = element('span', [...name.trim()].slice(0, 2).join('').toLocaleUpperCase('es') || '?', 'avatar');
  let hash = 0;
  for (const char of email) hash = (hash * 31 + char.charCodeAt(0)) % 6;
  node.classList.add(`hue-${hash}`);
  node.title = name;
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', name);
  return node;
}

export function usedLabels(tasks) {
  const seen = new Map();
  for (const task of tasks) for (const label of task.labels) if (!seen.has(label.toLocaleLowerCase('es'))) seen.set(label.toLocaleLowerCase('es'), label);
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'es'));
}

export function matchesFilters(task, { query = '', label = '', assignee = '', priority = '' }, me) {
  const text = query.trim().toLocaleLowerCase('es');
  if (text && ![task.title, task.description].some(value => (value ?? '').toLocaleLowerCase('es').includes(text))) return false;
  if (label && !task.labels.some(item => item.toLocaleLowerCase('es') === label.toLocaleLowerCase('es'))) return false;
  if (priority && task.priority !== priority) return false;
  if (assignee === '__me') return Boolean(me) && task.assignees.includes(me);
  if (assignee === '__none') return task.assignees.length === 0;
  return !assignee || task.assignees.includes(assignee);
}

export const filtersActive = filters => Boolean(filters.query.trim() || filters.label || filters.assignee || filters.priority);

/** Readable Spanish sentence for one history event. */
export function describeEvent(event, members, stateName) {
  const who = memberName(event.actor, members);
  const detail = event.detail ?? {};
  const text = value => `«${value}»`;
  switch (event.action) {
    case 'created': return `${who} creó la tarea ${text(detail.title ?? '')}`;
    case 'edited': return `${who} editó la tarea (${(detail.fields ?? []).map(field => fieldNames[field] ?? field).join(', ')})`;
    case 'moved': return `${who} movió la tarea de ${stateName(detail.from)} a ${stateName(detail.to)}`;
    case 'archived': return `${who} archivó la tarea`;
    case 'restored': return `${who} restauró la tarea`;
    case 'checklist_added': return `${who} añadió la subtarea ${text(detail.text)}`;
    case 'checklist_edited': return `${who} editó la subtarea ${text(detail.text)}`;
    case 'checklist_done': return `${who} completó la subtarea ${text(detail.text)}`;
    case 'checklist_undone': return `${who} reabrió la subtarea ${text(detail.text)}`;
    case 'checklist_removed': return `${who} eliminó la subtarea ${text(detail.text)}`;
    case 'link_added': return `${who} añadió el enlace ${text(detail.title)}`;
    case 'link_removed': return `${who} eliminó el enlace ${text(detail.title)}`;
    case 'commented': return `${who} comentó la tarea`;
    case 'comment_deleted': return `${who} eliminó un comentario`;
    default: return `${who} hizo un cambio en la tarea`;
  }
}

export function priorityBadge(priority) {
  const badge = element('span', undefined, 'priority-badge');
  badge.dataset.priority = priority;
  badge.append(element('span', priorityMarks[priority] ?? '', 'priority-mark'), document.createTextNode(priorityNames.get(priority) ?? priority));
  badge.setAttribute('aria-label', `Prioridad ${(priorityNames.get(priority) ?? priority).toLocaleLowerCase('es')}`);
  return badge;
}

export function labelChips(labels) {
  const list = element('ul', undefined, 'chips');
  for (const label of labels) list.append(element('li', label, 'chip'));
  return list;
}

/** Card body below the title: assignees, due date and counters. The subtask counter is a toggle when `onToggle` is given. */
export function cardMeta(task, { members, today, time, expanded = false, onToggle }) {
  const meta = element('div', undefined, 'note-meta');
  if (task.assignees.length) {
    const people = element('span', undefined, 'avatars');
    for (const email of task.assignees) people.append(avatar(email, members));
    meta.append(people);
  } else if (task.legacyOwner) meta.append(element('span', `Responsable: ${task.legacyOwner}`));
  if (task.due) {
    const deadline = task.dueTime || '23:59';
    const late = task.state !== 'done' && (task.due < today || (task.due === today && deadline < time));
    meta.append(element('span', `Límite: ${formatDay(task.due)} · ${deadline} (Madrid)${late ? ' (vencida)' : ''}`, late ? 'is-overdue' : undefined));
  } else meta.append(element('span', 'Sin fecha límite'));
  const done = task.checklist.filter(item => item.done).length;
  if (task.checklist.length) {
    const progress = element(onToggle ? 'button' : 'span', `${done}/${task.checklist.length} subtareas`);
    progress.setAttribute('aria-label', `Subtareas completadas: ${done} de ${task.checklist.length}`);
    if (onToggle) {
      progress.type = 'button';
      progress.id = `subtasks-toggle-${task.id}`;
      progress.className = 'subtask-toggle';
      progress.setAttribute('aria-expanded', String(expanded));
      progress.setAttribute('aria-controls', `card-subtasks-${task.id}`);
      progress.addEventListener('click', () => {
        const open = progress.getAttribute('aria-expanded') !== 'true';
        progress.setAttribute('aria-expanded', String(open));
        const list = document.getElementById(`card-subtasks-${task.id}`);
        if (list) list.hidden = !open;
        onToggle(open);
      });
    }
    meta.append(progress);
  }
  if (task.commentCount) meta.append(element('span', plural(task.commentCount, 'comentario', 'comentarios')));
  if (task.links.length) meta.append(element('span', plural(task.links.length, 'enlace', 'enlaces')));
  return meta;
}

/** Checkable subtask list shown under a card's counter; `onTick(item, box)` runs when a box changes. */
export function cardSubtasks(task, { expanded, onTick }) {
  const list = element('ul', undefined, 'card-subtasks');
  list.id = `card-subtasks-${task.id}`;
  list.hidden = !expanded;
  list.setAttribute('aria-label', `Subtareas de: ${task.title}`);
  for (const item of task.checklist) {
    const row = element('li');
    const label = element('label', undefined, 'check-row');
    const box = element('input');
    box.type = 'checkbox';
    box.id = `card-check-${task.id}-${item.id}`;
    box.checked = item.done;
    box.addEventListener('change', () => onTick(item, box));
    label.append(box, element('span', item.text));
    row.append(label);
    list.append(row);
  }
  return list;
}

/**
 * Fill the task dialog sections (links, subtasks, comments, history). In create mode (`ctx.local`) the lists
 * hold queued items that are sent when the task is saved, so subtasks have no checkbox yet.
 * `ctx.mutate(path, method, body, focusId)` performs a sub-resource request that answers with the new detail payload.
 */
export function renderDetail(detail, ctx) {
  const byId = id => document.getElementById(id);
  const { task, comments, history } = detail;
  const base = `/api/tasks/${task.id}`;
  const done = task.checklist.filter(item => item.done).length;
  byId('checklist-progress').textContent = task.checklist.length && !ctx.local ? `${done}/${task.checklist.length} completadas` : '';
  const details = byId('checklist-details');
  if (task.checklist.length) details.dataset.revealed = 'true';
  const shown = details.dataset.revealed === 'true';
  details.hidden = !shown;
  byId('add-subtasks').hidden = shown;
  byId('checklist-summary').textContent = ctx.local ? `Subtareas (${task.checklist.length})` : `Subtareas (${done}/${task.checklist.length})`;
  byId('history-summary').textContent = `Historial (${history.length})`;
  byId('links-count').textContent = String(task.links.length);
  byId('comments-count').textContent = String(comments.length);
  byId('checklist').replaceChildren(...task.checklist.map(item => {
    const row = element('li');
    const label = element('label', undefined, 'check-row');
    if (ctx.local) label.append(element('span', item.text));
    else {
      const box = element('input');
      box.type = 'checkbox';
      box.id = `check-${item.id}`;
      box.checked = item.done;
      box.addEventListener('change', () => ctx.mutate(`${base}/checklist/${item.id}`, 'PATCH', { done: box.checked }, box.id));
      label.append(box, element('span', item.text));
    }
    const remove = element('button', 'Eliminar');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Eliminar subtarea: ${item.text}`);
    remove.addEventListener('click', () => ctx.mutate(`${base}/checklist/${item.id}`, 'DELETE', undefined, 'checklist-text'));
    row.append(label, remove);
    return row;
  }));
  byId('links').replaceChildren(...task.links.map(link => {
    const row = element('li');
    const anchor = element('a', link.title);
    if (/^https:\/\//i.test(link.url)) { anchor.href = link.url; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; }
    const remove = element('button', 'Eliminar');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Eliminar enlace: ${link.title}`);
    remove.addEventListener('click', () => ctx.mutate(`${base}/links/${link.id}`, 'DELETE', undefined, 'link-title'));
    row.append(anchor, remove);
    return row;
  }));
  byId('comments').replaceChildren(...comments.map(comment => {
    const row = element('li');
    const head = element('div', undefined, 'comment-head');
    head.append(element('strong', memberName(comment.author, ctx.members)), element('small', formatStamp(comment.createdAt)));
    row.append(head, element('p', comment.body, 'comment-body'));
    if (comment.author === ctx.me) {
      const remove = element('button', 'Eliminar');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Eliminar mi comentario');
      remove.addEventListener('click', () => ctx.mutate(`${base}/comments/${comment.id}`, 'DELETE', undefined, 'comment-body-input'));
      row.append(remove);
    }
    return row;
  }));
  byId('history').replaceChildren(...[...history].reverse().map(event => {
    const row = element('li', describeEvent(event, ctx.members, ctx.stateName));
    row.append(element('small', formatStamp(event.createdAt)));
    return row;
  }));
}
