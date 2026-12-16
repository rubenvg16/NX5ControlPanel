import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/board.css', import.meta.url), 'utf8');
const settings = html.slice(html.indexOf('<section id="settings-view"'), html.indexOf('<template id="nx5-social-template">'));
const groups = Object.fromEntries([...settings.matchAll(/<section class="card settings-group[^"]*" aria-labelledby="([^"]+)">([\s\S]*?)<\/section>/g)]
  .map(([, id, body]) => [id, body]));
const title = body => body.match(/<div class="card-head"><svg[\s\S]*?<\/svg><h3 id="[^"]+">([^<]+)<\/h3>/)?.[1];
const switches = body => [...body.matchAll(/<input id="notify-(\w+)"[^>]*type="checkbox"/g)].map(match => match[1]);

test('Ajustes is one page of grouped cards, each with an icon and a title', () => {
  assert.deepEqual(Object.values(groups).map(title),
    ['Tareas', 'Calendario y recordatorios', 'Directorio', 'Este dispositivo', 'Apariencia']);
});

test('each group holds its own switches and the form wraps every notification control', () => {
  assert.deepEqual(switches(groups['notify-title']), ['created', 'moved', 'edited', 'assigned', 'commented', 'checklist', 'links', 'archive']);
  assert.deepEqual(switches(groups['notify-calendar-title']), ['calendar']);
  assert.match(groups['notify-calendar-title'], /id="notify-eventMinutes"/);
  assert.match(groups['notify-calendar-title'], /id="notify-taskMinutes"/);
  assert.deepEqual(switches(groups['notify-directory-title']), ['directory']);
  for (const id of ['device-status', 'device-help', 'device-enable', 'device-disable', 'device-note']) assert.match(groups['device-title'], new RegExp(`id="${id}"`));
  const form = settings.match(/<form id="notify-form"[\s\S]*?<\/form>/)[0];
  for (const key of ['created', 'moved', 'edited', 'assigned', 'commented', 'checklist', 'links', 'archive', 'directory', 'calendar', 'eventMinutes', 'taskMinutes']) assert.match(form, new RegExp(`id="notify-${key}"`), key);
  assert.ok(!form.includes('theme-toggle') && !form.includes('device-'));
  assert.equal(settings.match(/id="notify-status"/g).length, 1);
  assert.equal(settings.match(/role="switch"/g).length, 9);
});

test('the theme button lives in Apariencia as a labelled switch and is gone from the header', () => {
  const header = html.slice(html.indexOf('<header class="masthead">'), html.indexOf('</header>'));
  assert.ok(!header.includes('theme-toggle'));
  assert.equal(html.match(/id="theme-toggle"/g).length, 1);
  assert.match(groups['appearance-title'], /<strong>Modo oscuro<\/strong><small>[^<]{12,}<\/small>/);
  assert.match(groups['appearance-title'], /id="theme-toggle"[^>]*type="button"[^>]*aria-label="Modo oscuro"[^>]*aria-pressed=/);
  assert.ok(!css.includes('.theme-label'));
});
