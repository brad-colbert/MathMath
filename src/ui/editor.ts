// MathMath: math on paper, in the browser.
// Copyright (C) 2026 Pelican Labs, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero
// General Public License as published by the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the
// implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General Public
// License for more details.
//
// You should have received a copy of the GNU Affero General Public License along with this program. If not,
// see <https://www.gnu.org/licenses/>.

/**
 * The one math editor. It stays mounted and moves over the active region: a field created on
 * demand loses keystrokes while it starts. Keys that behave as in Mathcad are handled here.
 */
import { matchingPoint } from './caret.js';
import * as mathlive from 'mathlive';
import { exactStrings } from './markup.js';
import { exprToTarget, readTex } from '../latex/latex.js';

// MathLive's types export this class ambiguously, though it's there at runtime.
interface Field extends HTMLElement {
  mathVirtualKeyboardPolicy: string;
  menuItems: unknown[];
  smartFence: boolean;
  inlineShortcuts: Record<string, string>;
  mode: string;
  position: number;
  readonly lastOffset: number;
  selection: { ranges: [number, number][]; direction?: string };
  getValue(...args: unknown[]): string;
  setValue(value: string, options?: object): void;
  insert(value: string, options?: object): boolean;
  executeCommand(command: string | unknown[]): boolean;
  getElementInfo(offset: number): { depth?: number; bounds?: DOMRect; latex?: string } | undefined;
  getOffsetFromPoint(x: number, y: number, options?: { bias?: -1 | 0 | 1 }): number;
}
type MathfieldElement = Field;
const MathfieldElement = (mathlive as unknown as {
  MathfieldElement: (new () => Field) & { fontsDirectory: string | null; soundsDirectory: string | null };
}).MathfieldElement;

/**
 * Ctrl+G pairs, as in Mathcad, which follows the Symbol font: q is θ, f is φ, j is ϕ, c is χ.
 * Only letters the reader knows are listed, so capitals that look like Latin letters are left out.
 */
const TO_GREEK: Record<string, string> = {
  a: '\\alpha', b: '\\beta', c: '\\chi', d: '\\delta', e: '\\varepsilon', f: '\\varphi', g: '\\gamma', h: '\\eta',
  i: '\\iota', j: '\\phi', k: '\\kappa', l: '\\lambda', m: '\\mu', n: '\\nu', p: '\\pi', q: '\\theta', r: '\\rho',
  s: '\\sigma', t: '\\tau', u: '\\upsilon', w: '\\omega', x: '\\xi', y: '\\psi', z: '\\zeta',
  D: '\\Delta', F: '\\Phi', G: '\\Gamma', L: '\\Lambda', P: '\\Pi', Q: '\\Theta', S: '\\Sigma', W: '\\Omega', Y: '\\Psi',
};
const FROM_GREEK = Object.fromEntries(Object.entries(TO_GREEK).map(([k, v]) => [v, k]));

/** A phone or tablet: a touch screen with no fine pointer. */
export const touchScreen = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

const PROGRAM_OPEN = '\\begin{array}{|l}';
/** Math evaluated symbolically, which ends in its arrow. */
const SYMBOLIC = /\\(to|rightarrow)\s*$/;
const PROGRAM_CLOSE = '\\end{array}';

MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;

function previousChar(field: MathfieldElement): string {
  const at = field.position;
  return at > 0 ? field.getValue(at - 1, at, 'latex-unstyled') : '';
}

/**
 * Space grows the selection through the expression, one level at a time.
 * MathLive has no such command, so this walks outward by depth.
 */
export function growSelection(field: MathfieldElement): void {
  const last = field.lastOffset;
  const depthAt = (o: number): number => field.getElementInfo(o)?.depth ?? 0;
  const [start, end] = field.selection.ranges[0]!;
  const [a, b] = start === end ? [Math.max(0, start - 1), start] : [start, end];
  let depth = Infinity;
  for (let i = a + 1; i <= b; i++) depth = Math.min(depth, depthAt(i));
  const widen = (d: number): [number, number] => {
    let [lo, hi] = [a, b];
    while (lo > 0 && depthAt(lo) >= d) lo--;
    while (hi < last && depthAt(hi + 1) >= d) hi++;
    return [lo, hi];
  };
  let next = widen(depth);
  while (start !== end && next[0] === start && next[1] === end && depth > 0) next = widen(--depth);
  const whole = start !== end && next[0] === start && next[1] === end;
  field.selection = { ranges: [whole ? [0, last] : next], direction: 'forward' };
}

/** Math with blanks to fill in. Tab moves to the next blank. */
export type MatrixOp = 'transpose' | 'column' | 'vectorize' | 'bars' | 'addRow' | 'addColumn';

/** An empty matrix of the given size, its elements left as blanks to fill. */
export const matrixTemplate = (rows: number, cols: number): string =>
  `\\begin{pmatrix}${Array.from({ length: rows }, () => Array.from({ length: cols }, () => '#?').join('&')).join('\\\\')}\\end{pmatrix}`;

export const TEMPLATES = {
  integral: '\\int_{#?}^{#?}#?\\,\\mathrm{d}#?',
  derivative: '\\frac{\\mathrm{d}}{\\mathrm{d}#?}#?',
  /** The order goes in above only; it's printed below too once the region is done. */
  nthDerivative: '\\frac{\\mathrm{d}^{#?}}{\\mathrm{d}#?}#?',
  partial: '\\frac{\\partial}{\\partial #?}#?',
  nthPartial: '\\frac{\\partial^{#?}}{\\partial #?}#?',
  sum: '\\sum_{#?=#?}^{#?}#?',
  product: '\\prod_{#?=#?}^{#?}#?',
  /** Over every value of a range variable, with no limits written, as Mathcad's `$` and `#`. */
  rangeSum: '\\sum_{#?}#?',
  rangeProduct: '\\prod_{#?}#?',
  limit: '\\lim_{#?\\to #?}#?',
  antiderivative: '\\int #?\\,\\mathrm{d}#?',
  matrix: '\\begin{pmatrix}#?&#?\\\\#?&#?\\end{pmatrix}',
};

export interface EditorEvents {
  /** `next` moves on to a plot's next slot. */
  commit: (next: 'stay' | 'below' | 'next') => void;
  startText: () => void;
  startPlot: () => void;
  /** After each change to the math, and when the editor closes. */
  changed?: () => void;
  /** = asked for the answer of the whole of the math, not an equality: the sheet can calculate it now. */
  evaluated?: () => void;
  closed?: () => void;
}

/**
 * Whether the math before the cursor ends in a name with digits, as J0, not a number, as 2e3 or 1.5. MathLive's
 * offsets run straight through groups, so this walks back one character at a time: an empty one is the edge of a
 * group, such as the ( of acosh(0, where the name has ended.
 */
function endsInName(field: Field): boolean {
  const char = (k: number): string => (k > 0 ? field.getValue(k - 1, k, 'latex-unstyled') : '');
  let k = field.position;
  if (!/^[0-9]$/.test(char(k))) return false;
  while (/^[0-9]$/.test(char(k))) k--;
  if (!/^[A-Za-z]$/.test(char(k))) return false;
  while (/^[A-Za-z]$/.test(char(k))) k--;
  return !/^[0-9.]$/.test(char(k));
}

/** Mathcad 14's keys for comparisons and Boolean operators (its Boolean toolbar), by key code. */
export const BOOLEAN_KEYS: Record<string, string> = {
  // An equality, where the caret is: a plain = goes to the end, to show the value.
  Equal: '=',
  Digit9: '\\le ', Digit0: '\\ge ', Digit3: '\\ne ',
  'Shift+Digit1': '\\lnot ', 'Shift+Digit7': '\\land ', 'Shift+Digit6': '\\lor ', 'Shift+Digit5': '\\oplus ',
};

export class Editor {
  readonly field: MathfieldElement;
  private open = false;
  private baseline = '';
  private inName = false;
  /** A slot holds one expression or a list, not a whole region. */
  private slotMode = false;
  /** True while insert() runs, so the keypad hook knows the math was placed, not tapped. */
  private placing = false;

  constructor(parent: HTMLElement, private events: EditorEvents) {
    const field = new MathfieldElement();
    field.id = 'editor';
    parent.appendChild(field);
    // On a touch screen MathMath's keypad (keypad.ts) shows while math is edited; with a keyboard, never.
    field.mathVirtualKeyboardPolicy = touchScreen() ? 'auto' : 'manual';
    field.menuItems = [];
    // Off, because a smart ( wraps everything to its right, such as the dx of an integral.
    field.smartFence = false;
    // None at all: stale shortcut state crashes a reused field, and the defaults rewrite typing.
    field.inlineShortcuts = {};
    field.addEventListener('keydown', (e) => this.onKey(e), { capture: true });
    field.addEventListener('input', () => this.events.changed?.());
    // The keypad's = and := keys insert straight into the field, past onKey: they're placed as the typed keys are.
    field.addEventListener('beforeinput', (e) => {
      if (this.placing || field.mode === 'text' || e.inputType !== 'insertText' || (e.data !== '=' && e.data !== '\\coloneq ')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.data === '=') this.evaluate();
      else this.define();
    }, { capture: true });
    this.field = field;
    this.hide();
  }

  private hide(): void {
    // Parked off the sheet, not hidden. A field shown and focused in the same tick loses the first
    // key, and MathLive's inner elements take clicks even with pointer-events off on the host.
    this.field.style.left = '-2000pt';
    this.field.style.top = '0';
  }

  get isOpen(): boolean {
    return this.open;
  }

  show(left: number, top: number, latex: string, slot = false): void {
    this.slotMode = slot;
    const f = this.field;
    f.style.left = `${left}pt`;
    f.style.top = `${top}pt`;
    // Math, always: left to itself, MathLive reads the new math in the mode at the old caret, so math last left with
    // the caret in a string came back as words, its LaTeX spelled out.
    f.setValue(latex, { silenceNotifications: true, mode: 'math' });
    this.baseline = f.getValue('latex-unstyled');
    this.inName = false;
    this.open = true;
    if (touchScreen()) f.mathVirtualKeyboardPolicy = 'auto';
    f.focus();
    f.position = f.lastOffset;
  }

  /**
   * Puts the caret where the math was clicked, at `x, y` in the window, rather than at the end. `drawn` is the math as
   * drawn on the paper, where the click was: the editor lays it out a little differently, so the glyph clicked is
   * found in it (caret.ts). Over a blank ■, the blank is chosen, so typing fills it. A click past the math, as on its
   * answer, leaves the caret at the end.
   */
  caretAt(x: number, y: number, drawn: Element): void {
    const f = this.field;
    const p = f.shadowRoot ? matchingPoint(drawn, f.shadowRoot, x, y) : null;
    if (!p) return;
    const at = f.getOffsetFromPoint(p.x, p.y);
    if (!(at >= 0 && at <= f.lastOffset)) return;
    f.position = at;
    // The atom at an offset is the one just before it: the blank is one of the two either side of the caret.
    for (const o of [at, at + 1]) {
      if (o < 1 || o > f.lastOffset) continue;
      const info = f.getElementInfo(o);
      const r = info?.bounds;
      if (info?.latex?.includes('placeholder') && r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom) {
        f.selection = { ranges: [[o - 1, o]], direction: 'forward' };
        return;
      }
    }
  }

  /** The math before and after the caret, for finding the name it's on. */
  aroundCaret(): { before: string; after: string } {
    const f = this.field;
    const at = f.position;
    return { before: f.getValue(0, at, 'latex-unstyled'), after: f.getValue(at, f.lastOffset, 'latex-unstyled') };
  }

  /** The math as parsed by the editor, not an echo of what was set. */
  value(): string {
    return exactStrings(this.field.getValue('latex-unstyled'), () => this.field.getValue('plain-text'));
  }

  /** True once something has been edited. Opening a region must not change it. */
  /** Selects everything, so typing replaces it. */
  selectAll(): void {
    this.field.executeCommand('selectAll');
  }

  edited(): boolean {
    return this.value() !== this.baseline;
  }

  /**
   * `reopening` keeps the focus, for when the editor opens again at once, on the next slot or a new region
   * below. Blurring there lost the focus a moment later, so the next keys typed went nowhere.
   */
  /** Finishes the math, as Esc ('stay') or Enter ('below') do: for the keypad's buttons. */
  finish(next: 'stay' | 'below'): void {
    if (this.open) this.events.commit(this.slotMode ? 'stay' : next);
  }

  /** Moves to the next blank ■, as Tab does. */
  nextBlank(): void {
    this.field.executeCommand('moveToNextPlaceholder');
  }

  /** Called when the editor closes for good, not to reopen at once: the keypad goes away then. */
  onClose: () => void = () => {};

  close(reopening = false): void {
    this.open = false;
    if (!reopening) {
      // MathLive keeps its keypad, and the focus, while its policy is 'auto': switched off first, both go.
      if (touchScreen()) this.field.mathVirtualKeyboardPolicy = 'manual';
      this.onClose();
      this.field.blur();
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
    this.hide();
    this.events.closed?.();
  }

  insert(latex: string): void {
    // Placed here on purpose: the keypad hook in the constructor leaves it alone.
    this.placing = true;
    try {
      this.field.insert(latex, { format: 'latex', selectionMode: 'placeholder' });
    } finally {
      this.placing = false;
    }
    this.field.focus();
  }

  /**
   * Matrix operators, applied to the selection, or else to what's just before the caret: transpose, a
   * column (M⟨j⟩), vectorize (the arrow), and |…|, the determinant of a square matrix or a vector's length.
   */
  matrixOp(kind: MatrixOp): void {
    const f = this.field;
    if (kind === 'addRow' || kind === 'addColumn') {
      f.executeCommand(kind === 'addRow' ? 'addRowAfter' : 'addColumnAfter');
      f.focus();
      return;
    }
    const [start, end] = f.selection.ranges[0]!;
    const selected = start !== end;
    const latex = {
      transpose: selected ? '{#@}^{\\mathsf{T}}' : '^{\\mathsf{T}}',
      column: selected ? '{#@}^{\\langle #?\\rangle}' : '^{\\langle #?\\rangle}',
      vectorize: selected ? '\\overrightarrow{#@}' : '\\overrightarrow{#?}',
      bars: selected ? '\\left|#@\\right|' : '\\left|#?\\right|',
    }[kind];
    f.insert(latex, { format: 'latex', selectionMode: 'placeholder' });
    f.focus();
  }

  /** Ctrl+G turns the letter before the caret into its Greek letter, or back. */
  private toggleGreek(): void {
    const f = this.field;
    const [start, end] = f.selection.ranges[0]!;
    if (f.mode !== 'math' || start !== end) return;
    const prev = previousChar(f).trim();
    const swap = TO_GREEK[prev] ?? FROM_GREEK[prev];
    if (!swap) return;
    f.executeCommand('deleteBackward');
    f.insert(swap, { format: 'latex' });
  }

  private consume(e: KeyboardEvent, run: () => void): void {
    e.preventDefault();
    e.stopPropagation();
    run();
  }

  /** Adds a line to the program under the caret, or starts one. */
  private programLine(): void {
    const f = this.field;
    const latex = this.value();
    if (latex.includes('\\begin{array}')) {
      f.executeCommand('addRowAfter');
      return;
    }
    const split = latex.indexOf('\\coloneq');
    const head = split >= 0 ? latex.slice(0, split + '\\coloneq'.length) : '';
    const body = split >= 0 ? latex.slice(split + '\\coloneq'.length) : latex;
    f.setValue(`${head}${PROGRAM_OPEN}${body.trim() || '\\placeholder{}'}\\\\\\placeholder{}${PROGRAM_CLOSE}`, { silenceNotifications: true, mode: 'math' });
    // A new program starts on its first line. Existing math stays there, and typing moves to the next.
    f.position = body.trim() ? f.lastOffset : 0;
    f.executeCommand(body.trim() ? 'moveToPreviousPlaceholder' : 'moveToNextPlaceholder');
  }

  /** The value with no arrow on the end, so a keyword or arrow can go there. */
  private atEnd(): void {
    const f = this.field;
    const latex = this.value();
    const bare = latex.replace(/\\to\s*$/, '');
    if (bare !== latex) f.setValue(bare, { silenceNotifications: true, mode: 'math' });
    f.position = f.lastOffset;
  }

  /** Asks for a symbolic result. */
  arrow(): void {
    if (this.value().trim() === '') return;
    this.atEnd();
    this.field.insert('\\to ', { format: 'latex' });
    this.events.commit('stay');
  }

  /** Adds a symbolic keyword. One with an argument waits for it. */
  keyword(name: string, takesArgument: boolean): void {
    if (this.value().trim() === '') return;
    this.atEnd();
    if (takesArgument) {
      this.field.insert(`\\ \\mathbf{${name}},#?\\to `, { format: 'latex', selectionMode: 'placeholder' });
      this.field.focus();
      return;
    }
    this.field.insert(`\\ \\mathbf{${name}}\\to `, { format: 'latex' });
    this.events.commit('stay');
  }

  /**
   * The atom at the top level of the math that the caret is inside, as LaTeX, and the math before it: '' and the
   * math before the caret when the caret is at the top level. Offsets inside an atom have depth > 0, and
   * getValue only reads whole atoms, so the atom is the difference between the math up to either side of it.
   */
  private enclosing(): { atom: string; before: string } {
    const f = this.field;
    const depth = (o: number): number => f.getElementInfo(o)?.depth ?? 0;
    const upTo = (o: number): string => f.getValue(0, o, 'latex-unstyled');
    const at = f.position;
    if (depth(at) === 0) return { atom: '', before: upTo(at) };
    let start = at;
    while (start > 0 && depth(start) > 0) start--;
    let end = at;
    while (end < f.lastOffset && depth(end) > 0) end++;
    const before = upTo(start);
    return { atom: upTo(end).slice(before.length).trim(), before };
  }

  /**
   * = shows the value of the whole expression, wherever the caret is, so it goes at the end: typed in a fraction's
   * denominator, in f(x's parentheses or in an exponent, it shows the value of all of it, and after a definition it
   * shows the value defined. Where an equality is what's being typed, it goes where the caret is: in if('s
   * condition, in a program, in a sum's limits, as i=1, and in symbolic math, as substitute, x=2 →. Ctrl+= types an
   * equality anywhere.
   */
  private evaluate(): void {
    const f = this.field;
    const [start, end] = f.selection.ranges[0] ?? [0, 0];
    if (this.slotMode || SYMBOLIC.test(this.value())) return this.insert('=');
    if (start === end) {
      const { atom, before } = this.enclosing();
      const call = before.replace(/\\mathrm\{([A-Za-z]+)\}\s*$/, '$1');
      const condition = atom.startsWith('\\left(') && /(^|[^A-Za-z0-9\\])if\s*$/.test(call);
      if (condition || atom.includes(PROGRAM_OPEN) || /^\\(sum|prod)\b/.test(atom)) return this.insert('=');
    }
    const latex = this.value();
    f.executeCommand('moveToMathfieldEnd');
    if (latex.trim() === '') return;
    // Asked for already: the caret goes after it, to the unit, rather than a second =.
    if (!/=\s*$/.test(latex)) this.insert('=');
    this.events.evaluated?.();
  }

  /**
   * := makes what's typed a definition of the whole of it, so it goes at the end: typed in f(x's parentheses or an
   * index, as when a function's arguments have just been typed, or in the middle of a name. Two exceptions: at the
   * very start, the math becomes the value, with a blank for the name, as ■ := 2+3; and with the caret after a name
   * typed in front of other math, as x|5+3, the := goes there, making x := 5+3. Once there is a := the caret is in
   * the value, and a : goes where it is.
   */
  private define(): void {
    const f = this.field;
    const latex = this.value();
    if (latex.trim() === '' || latex.includes('\\coloneq') || latex.includes('\\equiv')) return this.insert('\\coloneq ');
    // Symbolic math defines what's before its arrow, so := can't go at the end, after the arrow.
    if (SYMBOLIC.test(latex)) return this.insert('\\coloneq ');
    const [start, end] = f.selection.ranges[0] ?? [0, 0];
    if (start === end && start === 0) {
      this.insert('#?\\coloneq ');
      return;
    }
    const definable = (tex: string): boolean => {
      try {
        exprToTarget(readTex(tex));
        return true;
      } catch {
        return false;
      }
    };
    const inFront = start === end && start < f.lastOffset && (f.getElementInfo(start)?.depth ?? 0) === 0
      && !definable(latex) && definable(f.getValue(0, start, 'latex-unstyled'));
    if (!inFront) f.executeCommand('moveToMathfieldEnd');
    this.insert('\\coloneq ');
  }

  /** Inside a name's literal subscript, anything but a name character ends the subscript. */
  private endName(key: string): void {
    if (!this.inName || key.length !== 1 || /[A-Za-z0-9]/.test(key)) return;
    this.inName = false;
    this.field.mode = 'math';
    this.field.executeCommand('moveAfterParent');
  }

  private onKey(e: KeyboardEvent): void {
    const f = this.field;
    if ((e.ctrlKey || e.metaKey) && e.key === '.') return this.consume(e, () => this.arrow());
    // Consumed even when there's nothing to turn, so the browser's find bar doesn't open.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyG') return this.consume(e, () => this.toggleGreek());
    // Mathcad's matrix keys. Chrome keeps Ctrl+1 and Ctrl+6 for switching tabs, so the Matrix menu has these too.
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      if (e.code === 'KeyM') return this.consume(e, () => this.insert(TEMPLATES.matrix));
      if (e.code === 'Digit1') return this.consume(e, () => this.matrixOp('transpose'));
      if (e.code === 'Digit6') return this.consume(e, () => this.matrixOp('column'));
      if (e.code === 'Minus') return this.consume(e, () => this.matrixOp('vectorize'));
    }
    // Mathcad's keys for a sum or product with limits, and for the nth derivative.
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.code === 'Digit4' || e.code === 'Digit3')) {
      return this.consume(e, () => this.insert(e.code === 'Digit4' ? TEMPLATES.sum : TEMPLATES.product));
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'Slash') return this.consume(e, () => this.insert(TEMPLATES.nthDerivative));
    // Mathcad's Boolean keys. Chrome keeps Ctrl+3 and Ctrl+9 for switching tabs, so the Boolean menu has these too.
    const boolean = (e.ctrlKey || e.metaKey) && !e.altKey ? BOOLEAN_KEYS[`${e.shiftKey ? 'Shift+' : ''}${e.code}`] : undefined;
    if (boolean) return this.consume(e, () => this.insert(boolean));
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Inside a string every key is just text, except the quote that ends it.
    if (f.mode === 'text' && !this.inName && !['"', 'Escape', 'Enter', 'Tab'].includes(e.key)) return;
    this.endName(e.key);
    switch (e.key) {
      case 'Escape': return this.consume(e, () => {
        this.inName = false;
        this.events.commit('stay');
      });
      case 'Enter': return this.consume(e, () => this.events.commit(this.slotMode ? 'stay' : 'below'));
      case 'Tab':
        // In a slot, Tab goes to the next slot, unless there's still a blank to fill in this one.
        if (this.slotMode && !this.value().includes('\\placeholder')) this.consume(e, () => this.events.commit('next'));
        return;
      case '@':
        if (!this.slotMode && this.value() === '') this.consume(e, () => this.events.startPlot());
        return;
      case ' ': return this.consume(e, () => growSelection(f));
      case '(': return this.consume(e, () => this.insert('\\left(#?\\right)'));
      case ')': return this.consume(e, () => f.executeCommand('moveAfterParent'));
      case ':': return this.consume(e, () => this.define());
      case '=': return this.consume(e, () => this.evaluate());
      case '*': return this.consume(e, () => this.insert('\\cdot '));
      case ';': return this.consume(e, () => this.insert('..'));
      case '[': return this.consume(e, () => f.executeCommand('moveToSubscript'));
      case ']': return this.consume(e, () => this.programLine());
      case '&': return this.consume(e, () => this.insert(TEMPLATES.integral));
      case '$': return this.consume(e, () => this.insert(TEMPLATES.rangeSum));
      case '#': return this.consume(e, () => this.insert(TEMPLATES.rangeProduct));
      case '?': return this.consume(e, () => this.insert(TEMPLATES.derivative));
      case '{': return this.consume(e, () => this.insert('\\gets '));
      case '}': return this.consume(e, () => this.insert('\\ \\mathbf{if}\\ '));
      case '"':
        if (!this.slotMode && this.value() === '') return this.consume(e, () => this.events.startText());
        // Inside math, quotes make a string, as in "photo.jpg". A second quote ends it.
        return this.consume(e, () => {
          // A string's characters sit in the same group as the math around it, so leaving it means stepping over
          // the closing quote and going back to math: moving after the parent would leave a call's parentheses too,
          // and concat("a","b") would come out as concat("a"),"b".
          if (f.mode === 'text') {
            f.executeCommand('moveToNextChar');
            f.mode = 'math';
          } else {
            f.insert('\\text{""}', { format: 'latex' });
            f.executeCommand('moveToPreviousChar');
          }
        });
      case '.':
        // After a name, a period starts its literal subscript, as in Mathcad: x.max, and J0.sc after a digit too.
        if (/[A-Za-z]$/.test(previousChar(f)) || endsInName(f)) {
          this.consume(e, () => {
            f.executeCommand('moveToSubscript');
            f.mode = 'text';
            this.inName = true;
          });
        }
        return;
      default:
    }
  }
}
