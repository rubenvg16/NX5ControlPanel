import { element } from './task-detail.js';

/** Shared filter bar (S12): Filtros button with a count, and removable chips for the active filters.
 *  A filter is described as { label, clear, panel? }; `panel: false` marks one that lives on the bar itself
 *  (the search box), so it gets a chip but is not counted on the Filtros button. */
export const filterCount = filters => filters.filter(filter => filter.panel !== false).length;

export function syncFilterButton(button, filters) {
  const count = filterCount(filters);
  button.textContent = count ? `Filtros · ${count}` : 'Filtros';
}

/** Fills `container` with one chip per active filter plus «Limpiar»; hides it when nothing is active.
 *  `clear` is called after the filter descriptor's own clear (or after all of them) so the caller can re-render. */
export function renderFilterChips(container, filters, { clear, focus } = {}) {
  const chips = filters.map(filter => {
    const chip = element('button', `× ${filter.label}`, 'filter-chip');
    chip.type = 'button';
    chip.setAttribute('aria-label', `Quitar filtro: ${filter.label}`);
    chip.addEventListener('click', () => { filter.clear(); clear?.(); focus?.(); });
    return chip;
  });
  if (chips.length) {
    const all = element('button', 'Limpiar', 'filter-clear');
    all.type = 'button';
    all.addEventListener('click', () => { for (const filter of filters) filter.clear(); clear?.(); focus?.(); });
    chips.push(all);
  }
  container.replaceChildren(...chips);
  container.hidden = !chips.length;
}

/** Wires the Filtros button to open and close the panel of `bar` (class `is-open`). Returns { close }. */
export function bindFilterToggle(bar, button) {
  const set = open => {
    button.setAttribute('aria-expanded', String(open));
    bar.classList.toggle('is-open', open);
  };
  button.addEventListener('click', () => set(button.getAttribute('aria-expanded') !== 'true'));
  return { close: () => { button.setAttribute('aria-expanded', 'false'); bar.classList.remove('is-open'); } };
}
