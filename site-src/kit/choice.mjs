// demo/shell/choice.mjs: one of these, and the others are not; a segmented row of exclusive buttons.
// No state word on a button: colour and `aria-pressed` already say which is chosen.
// why: lessons/kit-choice.md#header

import { el } from './shell.mjs';
import { setIcon } from './icon-button.mjs';

/**
 * @param {object} o
 * @param {string} o.label            shown before the group, uppercased by CSS
 * @param {Array<[string, any]>} o.options  [visible name, value]
 * @param {number} [o.at]             index chosen at the start; -1 for none yet
 * @param {(value:any, name:string, i:number)=>void} [o.onPick]
 * @param {(value:any, name:string, i:number)=>string} [o.title]  tooltip for one option, keyed
 *   on its value, or '' for none. Not a third element of `options`: some callers use that slot.
 * @param {'row'|'column'} [o.orient]  which way the options run, default across; a column puts
 *   the label above.
 * @param {Array<string>} [o.icons]  one `icons.mjs` name per option: each button becomes the kit's
 *   square icon button, named by its option's visible name. Implies `radio`.
 * @param {boolean} [o.radio]  `role=radio` and `aria-checked` instead of `aria-pressed`, one tab
 *   stop, arrow keys move the choice (Home, End too).
 * @returns {{el:HTMLElement, get:()=>number, value:()=>any, set:(i:number, quiet?:boolean)=>void,
 *            disabled:(v:boolean)=>void, buttons:HTMLButtonElement[]}}
 * why: lessons/kit-choice.md#createchoice
 */
export function createChoice({ label, options, at = 0, onPick, title, orient = 'row', icons, radio = !!icons } = {}) {
  if (icons && icons.length !== options.length) throw new Error(`choice: ${icons.length} icons for ${options.length} options`);
  /**
   * `at: -1` means nothing is chosen yet, a real state: clamping it to 0 answers for the person.
   * why: lessons/kit-choice.md#at-none
   */
  let chosen = at < 0 ? -1 : Math.max(0, Math.min(options.length - 1, at));

  const wrap = el('span', 'pos-choice');
  /**
   * Standing up is `data-orient="column"`, not a second component; `row` writes nothing.
   * The stylesheet turns the overlap, the corners and the direction. Buttons stay `aria-pressed`,
   * not `role=radio`, unless `radio` or `icons` is given.
   * why: lessons/kit-choice.md#orient
   */
  if (orient === 'column') wrap.dataset.orient = 'column';
  if (label) wrap.append(el('span', 'pos-choice-l', label));
  // `step` is the join, reused rather than reimplemented.
  // why: lessons/kit-choice.md#join
  const seg = el('span', 'step pos-seg pos-choice-seg');
  wrap.append(seg);
  if (radio) {
    seg.setAttribute('role', 'radiogroup');
    if (label) seg.setAttribute('aria-label', label);
  }
  // The armed state: `aria-checked` on a radio (aria-pressed is not allowed there), `aria-pressed` otherwise.
  const ARMED = radio ? 'aria-checked' : 'aria-pressed';

  const buttons = options.map(([name, value], i) => {
    const b = el('button', '', name, { type: 'button', [ARMED]: String(i === chosen) });
    if (radio) b.setAttribute('role', 'radio');
    if (icons) setIcon(b, icons[i], name);
    const tip = title ? title(value, name, i) : '';
    if (tip) b.title = tip;
    b.onclick = () => set(i);
    seg.append(b);
    return b;
  });

  // One tab stop for a radio group: the chosen button, or the first while nothing is chosen.
  const rove = () => { if (radio) buttons.forEach((b, k) => { b.tabIndex = k === Math.max(0, chosen) ? 0 : -1; }); };
  rove();

  function set(i, quiet = false) {
    chosen = Math.max(0, Math.min(options.length - 1, i));
    buttons.forEach((b, k) => b.setAttribute(ARMED, String(k === chosen)));
    rove();
    if (!quiet) onPick?.(options[chosen][1], options[chosen][0], chosen);
  }

  // Arrows move the choice and the focus together, wrapping, as a native radio group does.
  // Disabled buttons are skipped; a group with all of them off takes no key.
  if (radio) seg.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const live = buttons.map((b, k) => (b.disabled ? -1 : k)).filter((k) => k >= 0);
    if (!live.length || (!step && e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    const at = live.indexOf(Math.max(0, buttons.indexOf(document.activeElement)));
    const to = e.key === 'Home' ? live[0] : e.key === 'End' ? live[live.length - 1]
      : live[((at < 0 ? 0 : at) + step + live.length) % live.length];
    if (to !== chosen) set(to);
    buttons[to].focus();
  });

  /**
   * Mark one option as pressed but not yet arrived, or `null` for none, for an effect seconds away.
   * A channel separate from `aria-pressed`; it sets the shell's own `data-busy` sweep.
   * why: lessons/kit-choice.md#pending
   */
  function pending(i) {
    buttons.forEach((b, k) => {
      if (i != null && k === i) b.dataset.busy = '1';
      else delete b.dataset.busy;
    });
  }

  return {
    el: wrap, buttons,
    get: () => chosen,
    value: () => options[chosen][1],
    set,
    pending,
    disabled: (yes) => buttons.forEach((b) => { b.disabled = !!yes; }),
  };
}

/**
 * A row of icon squares where exactly one is chosen: `createChoice` with `icons`, keyed by id.
 * @param {object} o
 * @param {string} [o.label]  shown before the row, and the group's accessible name
 * @param {Array<{id: string, icon: string, label: string}>} o.options  `label` names the button
 * @param {string} [o.value]  the id chosen at the start; the first when omitted
 * @param {(id: string) => void} [o.onChange]  on a press or an arrow key, not on `set`
 * @param {'row'|'column'} [o.orient]
 * @returns {{el: HTMLElement, buttons: HTMLButtonElement[], value: () => string,
 *            set: (id: string, quiet?: boolean) => void, disabled: (v: boolean) => void}}
 */
export function createIconChoice({ label, options, value, onChange, orient } = {}) {
  const ids = options.map((o) => o.id);
  if (new Set(ids).size !== ids.length) throw new Error('icon choice: two options share an id');
  const at = value === undefined ? 0 : ids.indexOf(value);
  if (at < 0) throw new Error(`icon choice: no option "${value}"`);
  const c = createChoice({
    label, orient, at,
    options: options.map((o) => [o.label, o.id]),
    icons: options.map((o) => o.icon),
    onPick: (id) => onChange?.(id),
  });
  return {
    el: c.el, buttons: c.buttons,
    value: () => c.value(),
    set: (id, quiet = true) => {
      const i = ids.indexOf(id);
      if (i < 0) throw new Error(`icon choice: no option "${id}"`);
      c.set(i, quiet);
    },
    disabled: c.disabled,
  };
}
