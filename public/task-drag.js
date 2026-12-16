/** Attach pointer, touch and keyboard task movement without owning persisted state.
 *  The optional `tabs` container holds `[data-tab-state]` buttons (the mobile column tabs) that also act as drop targets. */
export function attachTaskDrag({ board, tabs = null, states, getTask, isBusy, moveTask, announce }) {
  const doc = board.ownerDocument;
  const win = doc.defaultView;
  const stateNames = new Map(states);
  let selected = null;
  let pointer = null;
  let ghost = null;
  let frame = null;
  let ignoredClick = null;

  const lanes = () => board.querySelectorAll('.lane');
  const current = () => selected && !isBusy() && board.contains(selected.handle) &&
    getTask(selected.id)?.state === selected.state;
  const focusHandle = handle => { if (board.contains(handle)) handle.focus({ preventScroll: true }); };

  const cardsOf = lane => [...lane.querySelectorAll('.note')].filter(note => note !== selected?.note);
  const tabButtons = () => (tabs ? [...tabs.querySelectorAll('[data-tab-state]')] : []);
  const laneOf = state => [...lanes()].find(lane => lane.dataset.state === state);
  const indexAt = (lane, y) => cardsOf(lane).filter(note => { const rect = note.getBoundingClientRect(); return y > rect.top + rect.height / 2; }).length;
  const describe = () => {
    const total = cardsOf(laneOf(selected.target)).length + 1;
    return `Destino: ${stateNames.get(selected.target)}, posición ${selected.index + 1} de ${total}.`;
  };

  function paint(target, index = target === selected?.state ? selected?.origin : undefined) {
    if (selected) { selected.target = target; selected.index = index; }
    for (const note of board.querySelectorAll('.note')) note.classList.remove('drop-before');
    for (const lane of lanes()) {
      lane.classList.remove('drop-end');
      if (selected && target === lane.dataset.state && index !== undefined && !(target === selected.state && index === selected.origin)) {
        const cards = cardsOf(lane);
        if (cards[index]) cards[index].classList.add('drop-before'); else lane.classList.add('drop-end');
      }
      lane.classList.toggle('is-drop-target', Boolean(selected && target === lane.dataset.state && target !== selected.state));
      for (const button of lane.querySelectorAll('[data-drop-state]')) {
        button.hidden = !selected || lane.dataset.state === selected.state;
      }
    }
    for (const tab of tabButtons()) tab.classList.toggle('is-drop-target', Boolean(selected && target === tab.dataset.tabState && target !== selected.state));
  }

  function cancel({ message = false, focus = true } = {}) {
    const handle = selected?.handle ?? pointer?.handle;
    const captured = pointer;
    // Browsers may still emit a compatibility click after the pointer was canceled.
    if (captured) ignoredClick = captured.handle;
    selected?.note.classList.remove('is-picked', 'is-drag-source');
    selected?.handle.setAttribute('aria-pressed', 'false');
    selected = null;
    pointer = null;
    paint(null);
    ghost?.remove();
    ghost = null;
    board.classList.remove('has-picked-task');
    doc.body.classList.remove('is-dragging-task');
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    if (captured?.handle.hasPointerCapture?.(captured.id)) captured.handle.releasePointerCapture(captured.id);
    if (focus && handle) focusHandle(handle);
    if (message) announce('Movimiento cancelado.');
  }

  function taskAt(handle) {
    if (!handle || !board.contains(handle) || handle.disabled || isBusy()) return null;
    const id = Number(handle.dataset.dragTask);
    const task = getTask(id);
    const note = handle.closest('.note');
    const lane = handle.closest('.lane');
    return task && note && lane && stateNames.has(task.state) && lane.dataset.state === task.state ?
      { id, state: task.state, title: task.title, handle, note, target: task.state, origin: [...lane.querySelectorAll('.note')].indexOf(note) } : null;
  }

  function pick(task) {
    selected = task;
    selected.note.classList.add('is-picked');
    selected.handle.setAttribute('aria-pressed', 'true');
    board.classList.add('has-picked-task');
    paint(task.state);
    announce(`${task.title}. Izquierda y derecha cambian de columna, arriba y abajo de posición. Enter confirma, o pulsa Mover aquí${tabs ? ' o una pestaña' : ''}. Escape cancela.`);
  }

  function commit(state, index) {
    const task = selected;
    const valid = current() && stateNames.has(state) && (state !== task.state || (index !== undefined && index !== task.origin));
    cancel();
    if (valid) { if (index === undefined) moveTask(task.id, state); else moveTask(task.id, state, index); }
  }

  function targetAt(x, y) {
    const hit = doc.elementFromPoint(x, y);
    const tab = tabs && hit?.closest('[data-tab-state]');
    if (tab && tabs.contains(tab) && stateNames.has(tab.dataset.tabState)) return { state: tab.dataset.tabState, index: undefined };
    const lane = hit?.closest('.lane');
    return lane && board.contains(lane) && stateNames.has(lane.dataset.state) ? { state: lane.dataset.state, index: indexAt(lane, y) } : null;
  }

  function track() {
    if (!pointer?.dragging || !current()) return cancel({ focus: false });
    ghost.style.transform = `translate3d(${pointer.x - pointer.offsetX}px, ${pointer.y - pointer.offsetY}px, 0)`;
    const next = targetAt(pointer.x, pointer.y);
    if (selected.target !== (next?.state ?? null) || selected.index !== next?.index) {
      const columnChanged = selected.target !== (next?.state ?? null);
      paint(next?.state ?? null, next?.index);
      if (next && columnChanged && next.state !== selected.state) announce(`Destino: ${stateNames.get(next.state)}.`);
    }
  }

  function autoScroll() {
    frame = null;
    if (!pointer?.dragging || !current()) return cancel({ focus: false });
    const edge = 60;
    const speed = pointer.y < edge ? -12 * (1 - Math.max(0, pointer.y) / edge) :
      pointer.y > win.innerHeight - edge ? 12 * (1 - Math.max(0, win.innerHeight - pointer.y) / edge) : 0;
    if (speed) win.scrollBy(0, speed);
    track();
    if (pointer?.dragging) frame = win.requestAnimationFrame(autoScroll);
  }

  function lift() {
    if (getTask(pointer.task.id)?.state !== pointer.task.state || isBusy()) return cancel({ focus: false });
    pick(pointer.task);
    pointer.dragging = true;
    const rect = selected.note.getBoundingClientRect();
    pointer.offsetX = pointer.startX - rect.left;
    pointer.offsetY = pointer.startY - rect.top;
    ghost = selected.note.cloneNode(true);
    ghost.removeAttribute('id');
    for (const node of ghost.querySelectorAll('[id]')) node.removeAttribute('id');
    ghost.classList.add('task-drag-ghost');
    ghost.classList.remove('is-picked', 'is-drag-source');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    for (const node of ghost.querySelectorAll('button, input, select, textarea')) node.disabled = true;
    ghost.style.width = `${rect.width}px`;
    doc.body.append(ghost);
    selected.note.classList.add('is-drag-source');
    doc.body.classList.add('is-dragging-task');
    track();
    if (pointer?.dragging) frame = win.requestAnimationFrame(autoScroll);
  }

  function down(event) {
    if (event.button !== 0 || event.isPrimary === false || pointer || isBusy()) return;
    const handle = event.target.closest('[data-drag-task]');
    const task = taskAt(handle);
    if (!task) return;
    ignoredClick = null;
    cancel({ focus: false });
    pointer = { id: event.pointerId, handle, task, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, dragging: false };
    handle.setPointerCapture(event.pointerId);
    handle.focus({ preventScroll: true });
    event.preventDefault();
  }

  function move(event) {
    if (!pointer || event.pointerId !== pointer.id) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (!pointer.dragging && Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) >= 6) lift();
    if (pointer?.dragging) track();
  }

  function up(event) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const interaction = pointer;
    ignoredClick = interaction.handle;
    if (interaction.dragging) {
      const next = targetAt(event.clientX, event.clientY);
      commit(next?.state, next?.index);
    } else {
      const task = taskAt(interaction.handle);
      cancel({ focus: false });
      if (task) pick(task);
    }
  }

  function click(event) {
    const handle = event.target.closest('[data-drag-task]');
    if (handle && ignoredClick === handle && event.detail > 0) { ignoredClick = null; return; }
    const destination = event.target.closest('[data-drop-state]');
    if (destination && board.contains(destination) && selected && !destination.hidden) return commit(destination.dataset.dropState);
    if (!handle) return;
    const task = taskAt(handle);
    if (!task) return;
    const same = selected?.id === task.id;
    cancel({ focus: false });
    if (!same) pick(task);
  }

  /** A tab tap while a task is picked moves it to the end of that column; the click is consumed so the tab does not also switch. */
  function tabClick(event) {
    const tab = event.target.closest('[data-tab-state]');
    if (!tab || !tabs.contains(tab) || !selected || tab.dataset.tabState === selected.state || !stateNames.has(tab.dataset.tabState)) return;
    event.preventDefault();
    commit(tab.dataset.tabState);
  }

  function keydown(event) {
    if (event.key === 'Escape' && (selected || pointer)) { event.preventDefault(); return cancel({ message: true }); }
    const handle = event.target.closest('[data-drag-task]');
    if (!handle || !board.contains(handle)) return;
    const task = taskAt(handle);
    if (!task) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (selected?.id === task.id) commit(selected.target, selected.index);
      else { cancel({ focus: false }); pick(task); }
    } else if (selected?.id === task.id && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const index = states.findIndex(([state]) => state === selected.target);
        const target = states[Math.max(0, Math.min(states.length - 1, index + direction))][0];
        if (target !== selected.target) paint(target, target === selected.state ? selected.origin : cardsOf(laneOf(target)).length);
      } else {
        const last = cardsOf(laneOf(selected.target)).length;
        paint(selected.target, Math.max(0, Math.min(last, selected.index + direction)));
      }
      announce(`${describe()} Enter confirma; Escape cancela.`);
    }
  }

  const interrupted = event => { if (pointer?.id === event.pointerId) cancel({ message: true }); };
  const blur = () => cancel({ focus: false });
  const listeners = [[board, 'pointerdown', down], [board, 'pointermove', move], [board, 'pointerup', up],
    [board, 'pointercancel', interrupted], [board, 'lostpointercapture', interrupted], [board, 'click', click],
    [doc, 'keydown', keydown], [win, 'blur', blur], ...(tabs ? [[tabs, 'click', tabClick]] : [])];
  for (const [target, event, handler] of listeners) target.addEventListener(event, handler);
  return { cancel, active: () => Boolean(selected || pointer), destroy() { cancel({ focus: false }); for (const [target, event, handler] of listeners) target.removeEventListener(event, handler); } };
}
