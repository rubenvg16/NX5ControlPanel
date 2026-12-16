import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const script = ['board.js', 'task-detail.js', 'filter-bar.js'].map(file => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')).join('\n');

test('workspace keeps unique DOM hooks for all existing interactions', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'IDs must remain unique');
  for (const [, id] of script.matchAll(/byId\('([^']+)'\)/g)) {
    assert.ok(ids.includes(id), `Missing existing interaction hook: ${id}`);
  }
  for (const id of ['home-view', 'task-view', 'directory-view', 'show-home', 'show-tasks', 'show-directory']) {
    assert.ok(ids.includes(id), `Missing navigation hook: ${id}`);
  }
});

test('workspace provides a keyboard skip link and a named main landmark', () => {
  assert.match(html, /<a\b[^>]*class="skip-link"[^>]*href="#workspace"/);
  assert.match(html, /<main\b[^>]*id="workspace"[^>]*tabindex="-1"/);
  assert.match(html, /<nav\b[^>]*aria-label="Secciones del panel"/);
  assert.match(html, /<dialog\b[^>]*id="editor"[^>]*aria-labelledby="editor-title"/);
  assert.match(html, /<dialog\b[^>]*id="resource-editor"[^>]*aria-labelledby="resource-editor-title"/);
});

test('directory shows archived resources through a toggle inside Filtros, like Tareas, not a Mostrar option', () => {
  assert.match(html, /<button id="toggle-archived-resources" type="button" aria-pressed="false">Ver archivados<\/button>/);
  const panel = html.split('id="directory-filter-fields"')[1].split('id="directory-chips"')[0];
  assert.ok(panel.includes('id="toggle-archived-resources"'), 'toggle sits inside the Filtros panel, like Ver archivadas in Tareas');
  const tasksPanel = html.split('id="filter-fields"')[1].split('id="filter-chips"')[0];
  assert.ok(tasksPanel.includes('id="toggle-archived"'), 'Tareas keeps Ver archivadas inside its Filtros panel');
  const view = html.split('id="resource-view"')[1].split('</select>')[0];
  assert.match(view, /Activos/);
  assert.match(view, /Mis favoritos/);
  assert.doesNotMatch(view, /archived|Archivados/);
});

test('task board exposes filters, the archived view and the detail sections', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  for (const id of ['task-search', 'filter-label', 'filter-assignee', 'filter-priority', 'toggle-archived', 'archived-view', 'archived-list', 'confirm-dialog', 'confirm-ok',
    'label-input', 'assignees', 'checklist', 'checklist-form', 'links', 'link-form', 'link-error', 'comments', 'comment-form', 'history', 'archive-task', 'task-extra']) {
    assert.ok(ids.includes(id), `Missing task board hook: ${id}`);
  }
  assert.match(html, /<option value="__me">Mis tareas<\/option>/);
  assert.match(html, /<button id="toggle-archived"[^>]*>Ver archivadas<\/button>/);
  assert.match(html, /<textarea name="description"/);
  assert.match(html, /<dialog\b[^>]*id="confirm-dialog"[^>]*aria-labelledby="confirm-title"/);
  for (const [value, name] of [['urgent', 'Urgente'], ['high', 'Alta'], ['medium', 'Media'], ['low', 'Baja']]) assert.match(html, new RegExp(`<option value="${value}"[^>]*>${name}</option>`));
});

test('task dialog is one layout: fields, links, subtasks, comments, history, actions last', () => {
  const at = text => { const index = html.indexOf(text); assert.ok(index >= 0, text); return index; };
  const order = ['<form id="entry"', 'id="links-title"', 'id="add-subtasks"', 'id="comments-title"', '<details id="history-details"', 'id="archive-task"', 'id="dialog-actions"'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(html, /<button id="add-subtasks"[^>]*>\+ Añadir subtareas<\/button>/);
  assert.match(html, /<details id="checklist-details"[^>]*\bhidden>\s*<summary>.*<span[^>]*id="checklist-summary">Subtareas<\/span>/);
  assert.match(html, /<details id="history-details"[^>]*>\s*<summary>.*<span[^>]*id="history-summary">Historial<\/span>/);
  assert.doesNotMatch(html, /<details id="history-details"[^>]*\bopen\b/);
  assert.match(html, /<button class="primary" type="submit" form="entry" id="save-task">Agregar nota<\/button>/);
  assert.match(html, /<div id="edit-only" hidden>/);
  assert.match(script, /Historial \(\$\{history\.length\}\)/);
  assert.match(script, /Subtareas \(\$\{done\}\/\$\{task\.checklist\.length\}\)/);
  assert.match(script, /se guardan al pulsar «Agregar nota»/);
});

test('create mode queues links, subtasks and one comment and sends them after the task', () => {
  assert.match(script, /'\/api\/tasks', 'POST'/);
  const order = ['links', 'checklist', 'comments'].map(path => script.indexOf(`path: '${path}'`));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every(index => index >= 0));
  assert.match(script, /La nota se creó, pero no se pudo guardar/);
});

test('cards with subtasks get an accessible toggle that ticks items in place', () => {
  assert.match(script, /aria-expanded/);
  assert.match(script, /aria-controls/);
  assert.match(script, /checklist\/\$\{item\.id\}`, 'PATCH', \{ done: box\.checked \}/);
  assert.match(script, /expandedCards\.clear\(\)/);
});

test('task UI renders user text safely and keeps external links isolated', () => {
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(script, /rel = 'noopener noreferrer'/);
  assert.match(script, /target = '_blank'/);
  assert.match(script, /\/api\/members/);
  for (const sentence of ['movió la tarea de', 'Borrar definitivamente', 'El enlace debe ser HTTPS']) assert.ok(script.includes(sentence) || html.includes(sentence), sentence);
  assert.doesNotMatch(script + html, /\b(Agregá|Completá|Actualizá|Volvé|Podés|Pulsá|Usá|Recargá)\b/);
});

test('task dialog sections are separate surfaces with an icon, a title and no emoji', () => {
  const dialog = html.slice(html.indexOf('<dialog id="editor"'), html.indexOf('<dialog id="confirm-dialog"'));
  assert.match(dialog, /<h3 id="fields-title">Datos de la tarea<\/h3>/);
  for (const [id, title] of [['links-title', 'Enlaces'], ['comments-title', 'Comentarios'], ['archive-title', 'Archivar']]) assert.match(dialog, new RegExp(`<h3 id="${id}">${title}</h3>`));
  assert.equal((dialog.match(/class="panel-icon" aria-hidden="true"/g) ?? []).length, 6);
  assert.equal((dialog.match(/class="panel-chevron" aria-hidden="true"/g) ?? []).length, 2);
  for (const id of ['links-count', 'comments-count']) assert.match(dialog, new RegExp(`id="${id}"`));
  assert.match(dialog, /<section class="danger-zone"[^>]*>[\s\S]*id="archive-task"/);
  assert.doesNotMatch(dialog, /\p{Extended_Pictographic}/u);
  const css = readFileSync(new URL('../public/board.css', import.meta.url), 'utf8');
  assert.match(css, /\.panel\[open\] > summary \.panel-chevron \{ transform: rotate\(180deg\)/);
  assert.ok(css.indexOf('.panel-chevron { transition') > css.indexOf('prefers-reduced-motion: no-preference'), 'chevron animation must respect reduced motion');
});

const css = ['board.css', 'task-drag.css'].map(file => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')).join('\n');
const dragScript = readFileSync(new URL('../public/task-drag.js', import.meta.url), 'utf8');

test('mobile board: column tabs follow the WAI-ARIA tabs pattern and control the lanes', () => {
  assert.match(html, /<div id="column-tabs"[^>]*role="tablist"[^>]*aria-label="Columnas del tablero"/);
  assert.match(script, /setAttribute\('role', 'tab'\)/);
  assert.match(script, /aria-selected/);
  assert.match(script, /aria-controls/);
  assert.match(script, /tab\.tabIndex = selected \? 0 : -1/);
  assert.match(script, /role = 'tabpanel'|'role', 'tabpanel'/);
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) assert.match(script, new RegExp(`\\b${key}:`), key);
  assert.match(script, /dataset\.tabState/);
  assert.match(script, /tab-count/);
  assert.match(script, /selectedState = 'pending'/, 'the tab is reset on sign-out');
  assert.match(script, /attachTaskDrag\(\{\s*board,\s*tabs:/);
  assert.match(script, /defaultPrevented/);
  assert.match(dragScript, /data-tab-state/);
  assert.match(css, /\.column-tabs \{ display: none/);
  assert.match(css, /@media \(max-width: 760px\)/);
});

test('mobile filters collapse behind a Filtros button that counts the active filters', () => {
  assert.match(html, /<button id="filters-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="filter-fields"[^>]*>Filtros<\/button>/);
  assert.match(html, /<label class="filter-search">Buscar<input id="task-search"/, 'the search stays on the bar, outside the collapsible panel');
  assert.doesNotMatch(html, /<div id="filter-fields"[^>]*>\s*<label[^>]*>Buscar<input id="task-search"/);
  assert.match(script, /aria-expanded|setAttribute\('aria-expanded'/);
  assert.match(script, /`Filtros · \$\{/);
  assert.match(css, /\.task-filters:not\(\.is-open\) > #filter-fields \{ display: none/);
});

test('mobile bottom nav: fixed bar with room for five items, sign-out in the header, safe areas respected', () => {
  assert.match(html, /<meta name="viewport" content="[^"]*viewport-fit=cover/);
  assert.match(html, /<header class="masthead">[\s\S]*<button id="signout-mobile"[^>]*class="header-signout"[\s\S]*Salir[\s\S]*<span class="visually-hidden"> del panel<\/span>[\s\S]*<\/header>/);
  assert.match(script, /for \(const id of \['signout', 'signout-mobile'\]\) byId\(id\)\.addEventListener\('click'/);
  assert.match(css, /nav\.actions \{[^}]*position: fixed[^}]*bottom: 0/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /nav button \{[^}]*flex: 1 1 0[^}]*min-width: 0/);
  assert.deepEqual([...html.split('</nav>')[0].matchAll(/<button id="show-([^"]+)"/g)].map(match => match[1]),
    ['home', 'tasks', 'calendar', 'directory', 'settings']);
  assert.match(css, /nav button \{[^}]*min-height: 52px[^}]*overflow-wrap: anywhere/);
  assert.match(css, /#signout \{ display: none/);
  assert.match(css, /#notice \{[^}]*bottom: calc\(/);
  const bottom = css.slice(css.indexOf('Mobile shell'));
  assert.match(bottom, /#team \{[^}]*padding-bottom: calc\(/);
});

test('mobile dialogs keep focused inputs clear of the sticky action bar and use 44px targets', () => {
  assert.match(html, /interactive-widget=resizes-content/);
  assert.match(css, /scroll-padding-bottom/);
  assert.match(css, /\.chip button \{[^}]*min-height: 44px/);
});

const liveScript = readFileSync(new URL('../public/live.js', import.meta.url), 'utf8');
const notifyTypes = [['created', 'Tarea nueva'], ['moved', 'Cambio de columna'], ['edited', 'Edición de tarea'], ['assigned', 'Te asignan una tarea'], ['commented', 'Comentarios'], ['checklist', 'Subtareas'], ['links', 'Enlaces'], ['archive', 'Archivar, restaurar y borrar'], ['directory', 'Directorio']];

test('live updates: header indicator, notices region and conflict bar are polite status regions', () => {
  assert.match(html, /<p id="live-status"[^>]*class="live-status"[^>]*aria-live="polite"[^>]*hidden>/);
  assert.match(html, /<div id="live-notices"[^>]*role="status"/);
  assert.match(html, /<div id="conflict-bar"[^>]*role="status"[^>]*hidden>[\s\S]*Otra persona ha cambiado esta tarea[\s\S]*<button id="conflict-reload"[^>]*>Recargar<\/button>/);
  for (const text of ['Reconectando…', 'Tu sesión ha caducado. Vuelve a entrar con Google.']) assert.ok(script.includes(text), text);
  assert.ok(!script.includes('En directo'), 'no "En directo" label anywhere');
  assert.match(html, /<div class="google-signin">\s*<span class="google-signin-face" aria-hidden="true">[\s\S]*Entrar con Google<\/span>\s*<div id="google-button"><\/div>\s*<\/div>/, 'our own button face, with Google\'s real button on top of it');
  assert.match(css, /\.google-signin #google-button \{[^}]*position: absolute;[^}]*opacity: 0;/, 'Google\'s button is invisible but still receives the click');
  assert.match(css, /\.google-signin:focus-within \.google-signin-face \{[^}]*outline: 2px solid var\(--focus\)/, 'keyboard focus on Google\'s button shows on our face');
  assert.match(script, /byId\('google-button'\)\.closest\('\.google-signin'\)\.classList\.add\('ready'\)/, 'the face only looks active once Google\'s button exists');
  assert.match(script, /indicator\.hidden = status === 'live'/, 'the indicator only shows while reconnecting');
  assert.match(script, /createLiveConnection\(/);
  assert.match(script, /live\?\.stop\(\)/, 'the stream stops on sign-out');
  assert.match(script, /fetch: \(path, options\)|createLiveConnection\(\{/);
  assert.match(css, /#live-notices \{[^}]*position: fixed/);
  assert.match(css, /body:has\(#team:not\(\[hidden\]\)\) #live-notices \{[^}]*bottom: calc\(var\(--bottom-nav\)/);
  assert.doesNotMatch(liveScript, /innerHTML|document\./, 'live.js stays DOM-free');
});

test('Ajustes: view, sidebar and bottom nav item, nine labelled switches with a hint each', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  for (const id of ['settings-view', 'show-settings', 'notify-form', 'notify-status', 'device-status', 'device-enable', 'device-disable', 'device-help', 'device-note']) assert.ok(ids.includes(id), id);
  assert.match(html, /<button id="show-settings"[^>]*aria-pressed="false">[\s\S]*Ajustes<\/button>/);
  assert.match(html, /<nav\b[^>]*aria-label="Secciones del panel"[\s\S]*id="show-settings"[\s\S]*<\/nav>/);
  for (const [key, label] of notifyTypes) {
    assert.match(html, new RegExp(`<input id="notify-${key}" type="checkbox" role="switch" name="${key}">`), key);
    assert.match(html, new RegExp(`<label[^>]*for="notify-${key}"[^>]*>\\s*<strong>${label}</strong>\\s*<small>[^<]{12,}</small>`), label);
  }
  assert.equal((html.match(/role="switch"/g) ?? []).length, 9);
  assert.match(html, /<button id="device-enable"[^>]*>Activar notificaciones en este dispositivo<\/button>/);
  assert.match(html, /<button id="device-disable"[^>]*>Desactivar en este dispositivo<\/button>/);
  assert.match(html, /<p id="device-note"[^>]*>[^<]*HTTPS[^<]*iPhone[^<]*pantalla de inicio/);
  for (const key of ['created', 'moved', 'edited', 'assigned', 'commented', 'checklist', 'links', 'archive', 'directory']) assert.ok(script.includes(`'${key}'`) || html.includes(`notify-${key}`), key);
  assert.match(script, /\/api\/settings\/notifications/);
  assert.match(script, /\/api\/push\/subscriptions/);
  assert.match(script, /userVisibleOnly: true/);
  assert.match(script, /register\('\/sw\.js'\)/);
  assert.match(script, /Activadas en este dispositivo/);
  assert.match(script, /Bloqueadas por el navegador/);
  assert.match(script, /no admite notificaciones/);
});

test('installable shell: manifest link, apple touch icon and theme colour are in the page head', () => {
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(head, /<link rel="apple-touch-icon" href="\/brand\/nx5\.png">/);
  assert.match(head, /<meta name="theme-color" content="#2f2336">/);
});

test('explicit sign-out unsubscribes this device; stream and device code never use innerHTML', () => {
  assert.match(script, /unsubscribeDevice\(/);
  assert.match(script, /'\/api\/push\/subscriptions', 'DELETE'|\/api\/push\/subscriptions`?, \{ method: 'DELETE'|method: 'DELETE'/);
  assert.match(script, /for \(const id of \['signout', 'signout-mobile'\]\) byId\(id\)\.addEventListener\('click', explicitSignOut\)/);
});
