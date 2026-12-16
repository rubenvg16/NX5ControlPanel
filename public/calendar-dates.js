// Calendar keys are local YYYY-MM-DD values. Use UTC only for civil date arithmetic,
// so moving a week never adds a fixed number of hours to an actual event.
function moveDay(day, count) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export function shiftPeriod(day, view, delta) {
  if (view === 'week') return moveDay(day, delta * 7);
  const date = new Date(day);
  date.setUTCMonth(date.getUTCMonth() + delta, 1);
  return date.toISOString().slice(0, 10);
}

export function calendarDays(day, view) {
  const first = view === 'week' ? day : shiftPeriod(day, view, 0);
  const monday = moveDay(first, -((new Date(first).getUTCDay() + 6) % 7));
  const stop = view === 'week' ? moveDay(monday, 7) : shiftPeriod(day, view, 1);
  const days = [];
  for (let week = monday; week < stop; week = moveDay(week, 7)) {
    for (let i = 0; i < 7; i++) days.push(moveDay(week, i));
  }
  return days;
}

export function localInput(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function instant(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || localInput(date) !== value) {
    throw new Error(`La fecha u hora local no existe: ${value.replace('T', ' ')}.`);
  }
  return date.toISOString();
}

export function occurrences(start, end, until = start.slice(0, 10), frequency = 'weekly') {
  if (until < start.slice(0, 10)) throw new Error('La última fecha no puede ser anterior al inicio.');
  const result = [];
  const next = value => moveDay(value.slice(0, 10), frequency === 'daily' ? 1 : 7) + value.slice(10);
  while (start.slice(0, 10) <= until) {
    if (result.length === 260) throw new Error('Elige un máximo de 260 eventos.');
    const event = { start: instant(start), end: instant(end) };
    if (event.end <= event.start) throw new Error('El fin debe ser posterior al inicio.');
    result.push(event);
    start = next(start);
    end = next(end);
  }
  return result;
}

export function googleUrl({ title, start, end }) {
  const compact = stamp => stamp.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const query = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${compact(start)}/${compact(end)}` });
  return `https://calendar.google.com/calendar/render?${query}`;
}
