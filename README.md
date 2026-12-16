# Team task board

The panel supports one team. After signing in, **Inicio** shows up to three Drive documents (typed as document, sheet, presentation, folder or link) in a «Documentos del equipo» card, with buttons to open the whole directory or the contacts. Choose **Tareas** to open the board. Tasks are stored in `data/tasks.sqlite`; the first start of this version upgrades an existing file in place (back it up first). Keep that directory on a persistent volume and back it up before changing hosting. The design alternatives in `design/` are mockups.

## Shared directory

In **Directorio**, search names and descriptions or filter by category. Choose **Agregar recurso** or **Editar** to share a resource with the team. Use Drive, Contactos or Redes, or open **Nueva categoría** to create a shared category. Links must use HTTPS and are optional only for contacts. Never include passwords or links that grant access by themselves.

- **Favorito** toggles a personal shortcut in **Inicio → Mis favoritos**. Use **Mostrar → Mis favoritos** in the directory to see only your choices.
- **Archivar** hides the resource for everyone, including on Inicio. Open **Filtros** in the Directorio and press **Ver archivados** (as **Ver archivadas** in Tareas), then **Restaurar**, to bring it back with each member’s favorites intact.
- Shared changes refresh automatically. Use **Actualizar directorio** to reload manually.

## Shared calendar

Open **Calendario** after signing in. Choose **Mes** and select a day, browse **Semana**, or use **Agenda de próximos eventos** for ongoing and upcoming events. Times appear in your device’s local time zone.

- Choose **Nuevo evento**, enter a title, start and end, and select **Entrenamientos y scrims**, **Partidos y torneos**, **Reuniones**, **Contenido y redes** or **Otros eventos**.
- **Participantes** lists invited team members. Selection is optional and informational: everyone on the team can see and edit events, and nobody needs to confirm attendance.
- **Guardar** creates one event for the selected time interval. Editing or deleting affects only the selected event.
- **Añadir a mi Google Calendar** opens a draft for that event. Save it in Google to keep a personal copy. No participants are invited and later edits do not sync.

In any view, combine title search, category, participant and an inclusive local start-date range. **Solo mis eventos** means you’re listed as a participant. Select a category again to remove it, or use **Limpiar filtros** to clear everything. Day markers match the category buttons: blue for training, red for matches, purple for meetings, orange for content and green for other events.

Filters survive live updates and clear on sign-out. The open calendar refreshes on shared changes and reconnection without clearing an open form. Reopen **Calendario** to reload it manually. See the [calendar API](docs/calendar-api.md) for request formats.

## Task board

All invited members have the same permissions. Use **Nueva nota** to create a task with a title, an optional description, a priority (**Urgente**, **Alta**, **Media** or **Baja**), free-text labels, one or more **Responsables** chosen among the invited members, and an optional due date. A member appears by the name of their Google account once they have signed in at least once; before that, by their email address.

**Nueva nota** and **Editar** open the same dialog: the task fields first, then **Enlaces** (HTTPS links, for example to Drive; links that carry passwords or access tokens are rejected) and **Comentarios** (only the author can delete a comment), always visible; **Subtareas** are optional and only appear after pressing **+ Añadir subtareas** (once a task has subtasks they sit in a collapsible section showing the count, for example «Subtareas (2/5)»); in an existing task, a closed **Historial (n)** section records who created, edited, moved, archived or restored the task and who changed its subtasks, links or comments, followed by **Archivar tarea**. The **Cancelar** and **Agregar nota** / **Guardar cambios** buttons stay at the bottom of the dialog. When creating a note you can queue links, subtasks and one first comment; they are sent together when you press **Agregar nota**, and if any of them fails the dialog stays open on the created task and lists what was not saved. When editing, links, subtasks and comments are saved immediately.

A card with subtasks shows a «2/5 subtareas» button: it expands the list on the card, where you can tick subtasks without opening the task (it works by keyboard and touch, and stays expanded across refreshes until you sign out).

Filter the board by text, **Etiqueta**, **Responsable** (including **Mis tareas** and **Sin asignar**) or **Prioridad**. **Archivar tarea** hides a task from the board; **Ver archivadas** lists archived tasks, where **Restaurar** brings one back to the end of its column and **Borrar definitivamente** deletes it after confirmation, together with its subtasks, links, comments and history. Only archived tasks can be deleted. Tasks created before this version keep their former free-text owner, shown read-only until members are assigned.

## Interface controls

The header's **Modo oscuro** button switches the entire interface between light and dark. The panel follows the system theme until you choose one; your explicit choice is saved in this browser when local storage is available.

To move a task, drag its **Mover** handle onto another column, or onto another place in the same column to reorder it; the card is placed where you drop it. On touchscreens, the handle starts a drag while the rest of the card remains scrollable. You can also click or tap **Mover**, then **Mover aquí** in the destination column, which places the task at the end. With a keyboard, focus **Mover**, press Enter or Space, choose a column with the Left and Right arrow keys and a position with the Up and Down arrow keys, and press Enter or Space to confirm. Escape cancels. Tasks stay in place until the server confirms the move. If a request fails, or another member changed the board, use **Actualizar tareas** before retrying.

The Drive button and official social links adapt animated [Uiverse components](docs/uiverse-credits.md). They respect reduced-motion preferences. Restart the server after editing frontend assets, because the server loads those assets at startup.

## Live updates and notifications

Changes made by other members appear by themselves (board, an open task and the directory) over a Server-Sent Events stream (`GET /api/events`, same Google sign-in as the rest of the API). The header shows nothing while it is connected and **Reconectando…** while it retries (1 s, doubling up to 30 s); when it reconnects the panel reloads whatever it missed. Refreshes wait while you are dragging, have a card picked or are saving, and never move your focus. If someone changes the task you have open, the dialog updates by itself; if you have unsaved edits it keeps your text and offers **Recargar** («Otra persona ha cambiado esta tarea»); if they delete it, the dialog closes with a notice. Eligible changes by someone else also show a brief notice for about five seconds (at most three at once, none for reordering and none for your own changes), for example «Leo movió «Reservar sala» a Hecha». When the Google session expires you are signed out with «Tu sesión ha caducado. Vuelve a entrar con Google.»

**Ajustes** saves each member’s preferences separately. The nine task and directory switches remain independent. Calendar changes are optional: only named participants receive a notice, never the person making the change. The calendar still refreshes for everyone. Desktop browsers show brief notices inside the open panel, not system notifications.

Choose separate lead times for events and tasks (off by default; 5, 10, 15, 30, 60, 120 or 1440 minutes). Event reminders go only to participants; task reminders only to assignees of unfinished, unarchived tasks with a due date. Task deadlines use Madrid time and default to 23:59 if the time is blank. You can receive a reminder for your own event or task. The server must be running before the deadline. It records each reminder before handing it to Web Push, so a failed delivery is not automatically retried.

**On a phone**, open the panel over HTTPS. On iPhone, first use Share → **Añadir a pantalla de inicio** and launch it from there. In **Ajustes**, activate notifications on that phone and grant permission. Previously registered phones need explicit confirmation again; older subscriptions are ignored. Phone detection relies on browser identification, not screen width. Desktop and tablet users can still change their preferences. **Salir** unsubscribes this device.

Before publishing, set `VAPID_SUBJECT` and add 192/512 px (maskable) icons and a 180 px apple-touch-icon; the page already links `/manifest.webmanifest` and `/brand/nx5.png`.

## Staying signed in

Reloading the same tab restores the panel while the Google sign-in is valid. The server checks the session before displaying team data. Use **Salir** to sign out. If the Google credential expires, the server restarts, or the browser clears the tab’s session data or cookies, sign in again.

The panel keeps a session reference in `sessionStorage` and a separate `HttpOnly` cookie. Neither works alone. The panel does not save Google ID tokens in browser storage or on disk. Allow first-party cookies and tab storage for reloads to work.

## Local setup

1. Install Node.js 24 or newer and run `npm ci`.
2. In [Google Auth Platform](https://console.cloud.google.com/auth/clients), create a **Web application** OAuth client. Add `http://localhost` and `http://localhost:3000` as authorized JavaScript origins. If the Google project is in testing mode, register the invited accounts as Google test users too; that list is separate from the app invitation list.
3. Create a local `.env` file with two `NAME=value` lines. Set `GOOGLE_CLIENT_ID` to the web client ID and `INVITED_EMAILS` to the comma-separated Gmail or managed Google Workspace addresses that may access the board. A client secret is not used. Keep `.env` and the team’s addresses private. Restart the server after changing invitations.
4. Run `npm start` and visit `http://localhost:3000`. A non-invited account cannot read or modify tasks even if Google sign-in succeeds. This server only listens on the local machine. To share it remotely, a separate deployment must provide an HTTPS public origin registered with Google, a TLS reverse proxy, and persistent storage.

If port 3000 is already in use, set `PORT=3001` in `.env` (or in your shell) before running `npm start`. Open `http://localhost:3001` and add that exact origin to your Google OAuth client to enable sign-in.

Run `npm test` to check task persistence, validation and invitation enforcement with synthetic identities. For live acceptance, sign in with two invited accounts in separate browser profiles, create or move a note and refresh the other profile. Check that a third account not on the list cannot open the board. No real user data is needed for the automated tests.
