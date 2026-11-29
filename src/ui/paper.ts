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
 * The sheet of paper. Positions are in points, like the file format. The paper is continuous, with
 * dashed guides where pages break, because a worksheet can run for many pages.
 */
import { type Doc, FOLLOWS, GRID, type Item } from '../app/document.js';
import { tex } from '../latex/latex.js';
import { isEditable, regionLatex } from '../latex/region.js';
import { type Content, type NumberFormat, type Region, type TextRegion } from '../model/ast.js';
import { Editor } from './editor.js';
import { formatStored } from './format.js';
import { mathMarkup } from './markup.js';
import { drawPlot } from './plot.js';
import { DEFAULT_VIEW } from './plot3d.js';
import { drawSaves } from './save-image.js';
import { drawTraced } from './traced.js';
import { paletteFor } from './colormap.js';
import { drawText, flowWidth, forgetText } from './text.js';
import { type Numbering, type Target, isCaption, isFormatted, numberable, numbering, plainBlocks, refText, textBlocksOf } from '../model/richtext.js';
import { type RefChoice, RichEditor } from './richedit.js';
import { copiesOf, mathsOf, wordsOfDoc } from './richschema.js';
import { BUILTIN_MAPS, DEFAULT_MAP } from '../engine/colormaps.js';
import { getZoom, pointsPerPixel } from './zoom.js';
import { NEXT_SLOT, type Slot, type TitleSlot, isTitleSlot, slotLatex, titleText, withSlot, withTitle } from './slots.js';

const PT = 96 / 72;
/** Parts of a region that show on screen but don't print (see app.css): they don't decide its pages. */
const SCREEN_ONLY = '.saves, .traced, .handle, .readout, .slot.empty, .eq-number:empty';

/**
 * How far right and down what's drawn in a region reaches, in screen pixels: its words, pictures and plots, not its
 * box, which can be wider than its words and lower or higher than a hanging label.
 */
function inkOf(el: HTMLElement): { right: number; bottom: number } {
  const box = el.getBoundingClientRect();
  let right = box.left;
  let bottom = box.top;
  const take = (r: DOMRect): void => {
    if (r.width === 0 && r.height === 0) return;
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  };
  const range = document.createRange();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (!t.nodeValue?.trim() || t.parentElement?.closest(SCREEN_ONLY)) continue;
    range.selectNodeContents(t);
    take(range.getBoundingClientRect());
  }
  for (const pic of el.querySelectorAll('svg, canvas, img, .ML__frac-line, .ML__sqrt-line, .ML__delim-size1, .ML__delim-size2, .ML__delim-size3, .ML__delim-size4, .ML__left-right')) {
    if (!pic.closest(SCREEN_ONLY)) take(pic.getBoundingClientRect());
  }
  // Nothing drawn, as an empty region: its box.
  if (right === box.left && bottom === box.top) return { right: box.right, bottom: box.bottom };
  return { right, bottom };
}

/** The most pages a sheet prints on, across and down: past that, the first page width only. */
const MAX_PRINT_PAGES = 500;
/** How far under a plot or picture its caption may start, in points: about a line. */
const CAPTION_GAP = 12;
const DRAG_THRESHOLD = 4;
const LINE = 24;

const snap = (v: number): number => Math.round(v / GRID) * GRID;

/** A region's math, with the definition sign drawn with proper spacing. */
function display(latex: string): string {
  return latex.replace(/\\coloneq\s*/g, '\\mathrel{:=}').replace(/\\equiv\s*/g, '\\mathrel{\\equiv}');
}

/** One oversized or unusual region must never stop the rest of a sheet from drawing. */
function render(latex: string): string {
  try {
    return mathMarkup(latex);
  } catch {
    return mathMarkup('\\text{Too large to display}');
  }
}

type Press =
  | { kind: 'blank'; x: number; y: number }
  /** `math`: the press was on math in the text's words, which a click opens. */
  | { kind: 'region'; id: string; x: number; y: number; dragging: boolean; slot: Slot | null; math?: string; with?: string[] }
  | { kind: 'resize'; id: string; x: number; y: number; width: number; height: number }
  | { kind: 'rotate'; id: string; x: number; y: number; azimuth: number; elevation: number; was: { azimuth: number; elevation: number } | undefined };

type Editing =
  /**
   * `live`: the math last calculated while still being typed, as = asks, the undo it and the edit are one of, and
   * whether its answer is still to come.
   */
  | { kind: 'region'; region: Region; bottom: number; isNew: boolean; live?: { latex: string; join: string; pending: boolean } }
  | { kind: 'slot'; region: Region; slot: Slot }
  /** Math in the words of the text being typed, by id, in the element it's drawn in. */
  | { kind: 'inline'; id: string; dom: HTMLElement; latex: string };

const MIN_PLOT = { width: 96, height: 72 };

/** How long a region calculates before it gets the green box, in milliseconds. */
const CALC_BOX_DELAY = 100;

/** A surface's view after a drag: across turns it round, down tips it towards looking from above. */
function rotated(press: { azimuth: number; elevation: number }, dx: number, dy: number): { azimuth: number; elevation: number } {
  const azimuth = ((((press.azimuth - dx * 0.7) % 360) + 540) % 360) - 180;
  const elevation = Math.min(90, Math.max(-10, press.elevation + dy * 0.5));
  return { azimuth: Math.round(azimuth * 10) / 10, elevation: Math.round(elevation * 10) / 10 };
}

export class Paper {
  private views = new Map<string, HTMLElement>();
  private selected = new Set<string>();
  private editor: Editor;
  private editing: Editing | null = null;
  /** How much each text across the page has grown from answers in it, in points, since what's below last moved. */
  private grown = new Map<string, number>();
  /** Text just written and done with, until its answers are in: it only pushes down what it reaches. */
  private freshText: string | undefined;
  /**
   * The text being typed: its editor, its height as drawn when it opened (to keep what's below as far below it when
   * it's done) and the editor's own, and what's below, moved as it grows while typing.
   */
  private textEdit: {
    region: TextRegion; el: HTMLElement; editor: RichEditor; opened: number; base: number; below: string[]; fresh: boolean;
    /** Kept while still being typed, as math in it is finished, all as one step to undo, named by `join`. */
    kept: boolean; join: string;
  } | null = null;
  /** Counts texts opened, to tell their steps to undo apart. */
  private opened = 0;
  /** The math in text as of the last drawing: which text, by id. */
  private inline = new Map<string, { text: string; n: number }>();
  /** How headings, captions and equations are numbered, as of the last drawing or what's being typed. */
  private numbers: Numbering = { before: new Map(), equations: new Map(), targets: [], labels: new Map() };
  private calcTimer: ReturnType<typeof setTimeout> | undefined;
  /** How many times math has been calculated as it was typed, to tell each one's undo apart. */
  private lives = 0;
  /** The answer of the region being edited, grayed beside the editor. */
  private ghost = document.createElement('div');
  /** A plot title being typed in place. */
  private titleEdit: { region: Region; slot: TitleSlot; el: HTMLElement } | null = null;
  private crosshair: HTMLElement;
  private marquee: HTMLElement | null = null;
  private press: Press | null = null;

  constructor(private sheet: HTMLElement, private doc: Doc) {
    this.crosshair = document.createElement('div');
    this.crosshair.id = 'crosshair';
    this.crosshair.textContent = '+';
    this.crosshair.hidden = true;
    sheet.appendChild(this.crosshair);
    this.editor = new Editor(sheet, {
      commit: (next) => this.commit(next),
      startText: () => this.startTextFromEmpty(),
      startPlot: () => this.startPlotFromEmpty(),
      changed: () => {
        this.freshGhost();
        this.placeGhost();
        this.roomForInline();
      },
      evaluated: () => this.evaluateNow(),
      closed: () => {
        this.ghost.hidden = true;
      },
    });
    this.ghost.className = 'ghost-answer';
    this.ghost.hidden = true;
    sheet.appendChild(this.ghost);
    // Text measured before its font arrived may wrap, and so break across pages, differently once it has.
    document.fonts?.addEventListener('loadingdone', () => this.redrawText());
    doc.onChange = (ids) => {
      if (doc.answering) this.drawAnswers(ids);
      else this.draw(ids);
      this.liveGhost(ids);
      this.settleAnswers();
    };
    doc.onCalculating = (id) => this.calculating(id);
    sheet.addEventListener('mousedown', (e) => this.onDown(e));
    window.addEventListener('mousemove', (e) => this.onMove(e));
    window.addEventListener('mouseup', (e) => this.onUp(e));
    this.touch(sheet);
    document.addEventListener('keydown', (e) => this.onKey(e));
    this.draw(null);
  }

  /**
   * A finger: a tap does what a click does, but only once the finger lifts without moving, since a finger
   * that moves is scrolling the desk, which the browser takes over (and cancels the press). A selected region,
   * a plot's resize handle or a surface's turning area takes the press at once, so it can be dragged.
   */
  private touch(sheet: HTMLElement): void {
    let tap: PointerEvent | null = null;
    // A long press on a region selects it without opening it, so a second touch can drag it.
    let hold: ReturnType<typeof setTimeout> | undefined;
    sheet.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      // In the math or text being edited, the finger places the caret there, as the editor handles it.
      const inside = e.target as Node;
      if (this.editor.field.contains(inside) || this.textEdit?.el.contains(inside)) return;
      // No mouse events follow a touch handled here, so a tap isn't handled twice.
      e.preventDefault();
      if (!e.isPrimary) {
        tap = null;
        return;
      }
      const target = e.target as HTMLElement;
      if (target.closest('.region.selected, .handle, .rotate-area')) {
        this.onDown(e);
        return;
      }
      tap = e;
      // A long press on math in text selects the text it's part of.
      const at = target.closest<HTMLElement>('.region');
      const view = at?.classList.contains('inline') ? at.parentElement?.closest<HTMLElement>('.region') ?? null : at;
      clearTimeout(hold);
      if (view) {
        hold = setTimeout(() => {
          if (tap !== e) return;
          tap = null;
          this.commitAll();
          this.select([view.dataset.id!]);
        }, 500);
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      if (tap && Math.hypot(e.clientX - tap.clientX, e.clientY - tap.clientY) >= 12) clearTimeout(hold);
      if (this.press) this.onMove(e);
    });
    window.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      clearTimeout(hold);
      if (tap && Math.hypot(e.clientX - tap.clientX, e.clientY - tap.clientY) < 12) this.onDown(tap);
      tap = null;
      this.onUp(e);
    });
    window.addEventListener('pointercancel', (e) => {
      if (e.pointerType === 'mouse') return;
      tap = null;
      clearTimeout(hold);
      if (this.press?.kind === 'region') for (const id of this.selected) this.views.get(id)?.style.removeProperty('transform');
      this.press = null;
    });
  }

  get mathEditor(): Editor {
    return this.editor;
  }

  /** Point coordinates of a mouse event on the sheet. */
  private point(e: MouseEvent): { x: number; y: number } {
    const box = this.sheet.getBoundingClientRect();
    const k = pointsPerPixel();
    return { x: (e.clientX - box.left) * k, y: (e.clientY - box.top) * k };
  }

  private draw(ids: Set<string> | null): void {
    // Text being typed in a sheet that has gone, as when another is opened, goes with it, unsaved.
    if (this.textEdit && !this.doc.ws.texts.includes(this.textEdit.region)) {
      this.textEdit.editor.destroy();
      this.textEdit = null;
    }
    const items = this.doc.items();
    const inline = this.doc.inline();
    this.inline = inline;
    this.renumber();
    const live = new Set([...items.map((i) => i.region.id), ...inline.keys()]);
    for (const [id, el] of this.views) {
      if (!live.has(id)) {
        el.remove();
        this.views.delete(id);
        this.selected.delete(id);
      }
    }
    // Math in text first, so the text it's in can be drawn around it.
    for (const id of inline.keys()) this.drawInline(id);
    for (const item of items) {
      if (item.region.id === this.textEdit?.region.id || item.region.id === this.titleEdit?.region.id) continue;
      this.drawItem(item, ids === null || ids.has(item.region.id));
    }
    this.mountInline(inline.keys());
    this.drawPages();
  }

  /**
   * Draws what a calculation sent back. An answer in text across the page can make the text taller or shorter: how
   * much is added up while the calculation runs, for `settleAnswers` to move what's below once it's done.
   */
  private drawAnswers(ids: Set<string> | null): void {
    const before = this.mathTextHeights();
    this.draw(ids);
    // Text being typed moves what's below it as it shows, as it grows, and for real once it's done.
    this.pushBelow();
    for (const [id, h] of this.mathTextHeights()) {
      const was = before.get(id);
      if (was !== undefined && h !== was) this.grown.set(id, (this.grown.get(id) ?? 0) + h - was);
    }
  }

  /**
   * Once answers are calculated, moves what's below text across the page that they made taller or shorter by as
   * much, as when the text is typed in, with the edit that changed them: one undo takes both back. Text just written
   * only pushes what it now reaches, as when it's done with its answers in. Nothing moves while anything is being
   * typed or dragged, until it's done; nor for answers calculated on opening a sheet, or after undo or redo, as the
   * layout is already the one they were made for.
   */
  private settleAnswers(): void {
    if (this.doc.computing || this.textEdit || this.editing || this.titleEdit || this.press) return;
    const grown = [...this.grown].filter(([, dy]) => Math.abs(dy) > 0.5);
    const fresh = this.freshText;
    this.grown.clear();
    this.freshText = undefined;
    if (!this.doc.followsEdit || grown.length === 0) return;
    const heights = new Map(grown.map(([id, dy]) => [id, (this.views.get(id)?.offsetHeight ?? 0) / PT - dy]));
    this.reflow(() => {}, grown.some(([id]) => id === fresh) ? fresh : undefined, heights, FOLLOWS);
  }

  /** The height drawn of each text across the page that holds math, but the one being typed, in points. */
  private mathTextHeights(): Map<string, number> {
    const hosts = new Set([...this.inline.values()].map((at) => at.text));
    const out = new Map<string, number>();
    for (const t of this.doc.ws.texts) {
      const el = this.views.get(t.id);
      if (t.flow === true && hosts.has(t.id) && t.id !== this.textEdit?.region.id && el) out.set(t.id, el.offsetHeight / PT);
    }
    return out;
  }

  /** Math in a line of text: drawn as any math is, in an element of its own that its text holds. */
  private drawInline(id: string): HTMLElement | null {
    const region = this.doc.find(id)?.region as Region | undefined;
    if (!region) return null;
    let el = this.views.get(id);
    if (!el || !el.classList.contains('inline')) {
      el?.remove();
      el = document.createElement('div');
      el.className = 'region math inline';
      el.dataset.id = id;
      this.views.set(id, el);
    }
    el.classList.toggle('selected', this.selected.has(id));
    this.drawContent({ kind: 'math', region }, el);
    return el;
  }

  /** Puts math in text into the place its text keeps for it, wherever that is drawn now. */
  private mountInline(ids: Iterable<string>): void {
    for (const id of ids) {
      const el = this.views.get(id);
      const text = this.inline.get(id)?.text;
      const host = text === undefined ? null : this.views.get(text)?.querySelector(`.inline-math[data-math="${CSS.escape(id)}"]`);
      if (el && host && el.parentElement !== host) host.replaceChildren(el);
    }
  }

  /** What text needs to draw the math in it: when its math looks different, the text is drawn again around it. */
  private inlineFor(text: TextRegion): { key: string; mount: (root: HTMLElement) => void } | undefined {
    const ids = [...this.inline].filter(([, at]) => at.text === text.id).map(([id]) => id);
    if (ids.length === 0) return undefined;
    return {
      key: ids.map((id) => `${id}:${this.views.get(id)?.dataset.key ?? ''}`).join('|'),
      mount: () => this.mountInline(ids),
    };
  }

  /** Draws every text region afresh. */
  private redrawText(): void {
    for (const { id } of this.doc.ws.texts) {
      const el = this.views.get(id);
      if (el && id !== this.textEdit?.region.id) forgetText(el);
    }
    this.draw(null);
  }

  private drawItem(item: Item, content: boolean): void {
    const { id, left, top } = item.region;
    let el = this.views.get(id);
    // Math that was in a line of text, and is now on its own, as after an undo, is drawn afresh.
    if (el?.classList.contains('inline')) {
      el.remove();
      this.views.delete(id);
      el = undefined;
    }
    const fresh = !el;
    if (!el) {
      el = document.createElement('div');
      el.className = `region ${item.kind}`;
      el.dataset.id = id;
      this.views.set(id, el);
      this.sheet.insertBefore(el, this.crosshair);
    }
    const across = item.kind === 'text' && item.region.flow === true;
    el.style.left = `${across ? this.doc.ws.page.margins.left : left}pt`;
    el.style.top = `${top}pt`;
    el.classList.toggle('selected', this.selected.has(id));
    if (this.editing?.kind === 'region' && id === this.editing.region.id) {
      this.drawNumber(el, item.region as Region);
      return;
    }
    if (item.kind !== 'opaque' || fresh || content) this.drawContent(item, el);
    if (item.kind === 'math') this.drawNumber(el, item.region);
  }

  /** Counts what's numbered again, with the words being typed as they are now. */
  private renumber(): void {
    const edit = this.textEdit;
    const typed = edit?.editor ? edit.editor.blocks() : null;
    this.numbers = numbering(this.doc.ws, this.inline, edit && typed ? { id: edit.region.id, blocks: typed } : undefined);
  }

  /** How text is numbered, as a key: what references and heading numbers show. */
  private numberKey(): string {
    return JSON.stringify([[...this.numbers.before], this.numbers.targets.map((t) => [t.kind, t.n, t.label ?? '', t.words])]);
  }

  /** Text other than what's being typed, drawn again where its numbers or references have changed. */
  private redrawOtherText(): void {
    for (const region of this.doc.ws.texts) {
      const el = this.views.get(region.id);
      if (el && region.id !== this.textEdit?.region.id) this.drawContent({ kind: 'text', region }, el);
    }
  }

  /** What a reference shows now. */
  private refShown(label: string): { text: string; missing: boolean } {
    const target = this.numbers.labels.get(label);
    return { text: refText(target, this.doc.ws.textLook === 'paper'), missing: !target };
  }

  /** An equation's number, at the page's right margin level with it, or past its end when it's wider. */
  private drawNumber(el: HTMLElement, region: Region): void {
    const n = this.numbers.equations.get(region.id);
    let tag = el.querySelector<HTMLElement>(':scope > .eq-number');
    if (n === undefined) {
      tag?.remove();
      return;
    }
    if (!tag) {
      tag = document.createElement('span');
      tag.className = 'eq-number';
    }
    if (el.lastElementChild !== tag) el.appendChild(tag);
    tag.textContent = `(${n})`;
    const { page } = this.doc.ws;
    tag.style.left = `max(${page.width - page.margins.right - region.left}pt, calc(100% + 3em))`;
  }

  /** What a reference typed in `text` can name, in the order read. */
  private refChoices(text: TextRegion): RefChoice[] {
    this.renumber();
    const paper = this.doc.ws.textLook === 'paper';
    const clip = (s: string): string => (s.length > 60 ? `${s.slice(0, 57)}…` : s);
    return this.numbers.targets.map((t): RefChoice => {
      const shown = refText(t, paper);
      const title = t.kind === 'eq' ? shown : t.kind === 'fig' || t.kind === 'tab' ? `${shown}. ${clip(t.words)}` : paper ? `${shown}  ${clip(t.words)}` : clip(t.words);
      const choice: RefChoice = { title };
      if (t.kind === 'eq') {
        const math = this.views.get(t.region)?.querySelector('.katex');
        const preview = document.createElement('span');
        preview.className = 'ref-choice';
        preview.append(`${shown}  `);
        if (math) preview.appendChild(math.cloneNode(true));
        choice.preview = preview;
      }
      if (t.label !== undefined) choice.label = t.label;
      else if (t.region === text.id) choice.block = t.block!;
      else choice.give = () => this.giveLabel(t);
      return choice;
    });
  }

  /** Names a heading or caption in another text, as part of the text being typed's step to undo. */
  private giveLabel(t: Target): string | undefined {
    const edit = this.textEdit;
    const item = this.doc.find(t.region);
    if (!edit || item?.kind !== 'text' || t.block === undefined) return undefined;
    const label = `L${this.doc.newId()}`;
    this.doc.batch(() => this.doc.setLabel(item.region, t.block!, label), edit.join);
    edit.kept = true;
    return label;
  }

  private drawContent(item: Item, el: HTMLElement): void {
    if (item.kind === 'opaque') {
      el.style.width = `${item.region.width}pt`;
      el.style.height = `${item.region.height}pt`;
      el.title = item.region.kind === 'picture' && item.region.mime ? 'Picture' : `${item.region.kind}: shown as saved, and not recomputed`;
      if (item.region.png && !el.firstChild) {
        const img = document.createElement('img');
        img.src = `data:${item.region.mime ?? 'image/png'};base64,${item.region.png}`;
        img.alt = item.region.kind;
        img.draggable = false;
        el.appendChild(img);
      }
      return;
    }
    if (item.kind === 'text') {
      drawText(el, item.region, {
        page: this.doc.ws.page, look: this.doc.ws.textLook, counts: this.numbers.before.get(item.region.id), math: this.inlineFor(item.region), refs: (l) => this.refShown(l),
      });
      return;
    }
    // A plot or image keeps its last picture, faded, until it's recalculated. Not while a calculation
    // runs: that would flash a large picture on every edit.
    if (item.region.content.k === 'image' || item.region.content.k === 'plot') {
      const outdated = this.doc.computing ? '' : this.doc.behind;
      el.classList.toggle('stale', outdated !== '' && this.doc.outcomes.has(item.region.id));
      el.title = el.classList.contains('stale') ? outdated : '';
    }
    if (item.region.content.k === 'image') {
      this.drawImage(item.region, item.region.content, el);
      return;
    }
    if (item.region.content.k === 'plot') {
      const outcome = this.doc.outcomes.get(item.region.id);
      // Redraw only when the plot or its data changed: drawing replaces the plot's elements.
      const key = `${JSON.stringify(item.region.content)}|${this.selected.has(item.region.id)}`;
      const cache = el as HTMLElement & { plotKey?: string; plotData?: unknown };
      if (cache.plotKey === key && cache.plotData === outcome) return;
      cache.plotKey = key;
      cache.plotData = outcome;
      el.classList.add('plot');
      const c = item.region.content;
      // A vector field's default is dark ink, so the ramp is a choice it names.
      const palette = c.view === 'vector' && c.colorMap?.toLowerCase() === DEFAULT_MAP ? { rows: BUILTIN_MAPS[DEFAULT_MAP] }
        : c.view === 'surface' || c.view === 'contour' || c.view === 'vector' ? paletteFor(c.colorMap, outcome?.plot, this.doc.ws.assets) : {};
      drawPlot(el, c, outcome?.plot, outcome?.error, palette.rows);
      el.title = palette.problem ?? '';
      if (this.selected.has(item.region.id)) {
        const handle = document.createElement('div');
        handle.className = 'handle';
        handle.title = 'Drag to resize';
        el.appendChild(handle);
      }
      return;
    }
    const { latex, state, note } = this.mathView(item.region);
    const key = `${state}|${latex}`;
    if (el.dataset.key !== key) {
      el.innerHTML = render(latex);
      el.dataset.key = key;
    }
    el.classList.toggle('error', state === 'error');
    el.classList.toggle('stale', state === 'stale');
    el.classList.toggle('draft', state === 'draft');
    el.title = note;
    drawSaves(el, this.doc.outcomes.get(item.region.id)?.files);
    drawTraced(el, this.doc.outcomes.get(item.region.id)?.trace);
  }

  /** A matrix as an image. Until it's computed, or if it can't be, the stored picture stands in. */
  private drawImage(region: Region, c: Extract<Content, { k: 'image' }>, el: HTMLElement): void {
    const outcome = this.doc.outcomes.get(region.id);
    const key = `${JSON.stringify({ ...c, png: c.png ? c.png.length : 0 })}|${this.selected.has(region.id)}`;
    const cache = el as HTMLElement & { imageKey?: string; imageData?: unknown };
    if (cache.imageKey === key && cache.imageData === outcome) return;
    cache.imageKey = key;
    cache.imageData = outcome;
    el.classList.add('image');
    el.style.width = `${c.width}pt`;
    el.style.height = `${c.height}pt`;
    el.innerHTML = '';
    const frame = document.createElement('div');
    frame.className = 'frame';
    el.appendChild(frame);
    if (outcome?.image) {
      const { width, height, rgba } = outcome.image;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
      // Sharp pixels when a small matrix is enlarged; smooth when a photo is shrunk.
      if (width * 4 < c.width && height * 4 < c.height) canvas.classList.add('enlarged');
      frame.appendChild(canvas);
    } else if (c.png) {
      const img = document.createElement('img');
      img.src = `data:image/png;base64,${c.png}`;
      img.className = 'stand-in';
      img.draggable = false;
      frame.appendChild(img);
    }
    const label = document.createElement('div');
    label.className = `slot${c.expr ? '' : ' empty'}`;
    label.dataset.slot = 'expr';
    label.title = 'The matrix to show';
    label.innerHTML = c.expr ? render(tex(c.expr)) : '&#9632;';
    el.appendChild(label);
    el.classList.toggle('error', !!outcome?.error);
    const range = c.fit ? 'its own lowest to highest value' : '0 to 255';
    el.title = outcome?.error ?? (c.mode === 'rgb' ? `Color, from red, green and blue blocks side by side, ${range}`
      : c.falseColor ? `False color on the blue ramp, light to dark over ${range}` : `Gray levels over ${range}, or color from three matrices`);
    if (this.selected.has(region.id)) {
      const handle = document.createElement('div');
      handle.className = 'handle';
      handle.title = 'Drag to resize';
      el.appendChild(handle);
    }
  }

  private mathView(region: Region): { latex: string; state: 'ok' | 'error' | 'stale' | 'draft'; note: string } {
    const c: Content = region.content;
    const format: NumberFormat = (c.k === 'define' || c.k === 'eval' ? c.format : undefined) ?? this.doc.ws.format;
    if (c.k === 'draft') return { latex: c.latex, state: 'draft', note: `Can't read this yet: ${c.error}` };
    if (c.k === 'other') return { latex: `\\text{${c.tag}}`, state: 'stale', note: 'Not supported yet' };
    if (c.k === 'show') return { latex: regionLatex(c), state: 'ok', note: '' };
    if (c.k === 'plot' || c.k === 'image') return { latex: '', state: 'ok', note: '' };
    if (c.k === 'sym') return this.symView(region, c);
    if (c.k === 'include') {
      const outcome = this.doc.outcomes.get(region.id);
      const failed = outcome?.error;
      const name = (c.file || '(no file)').replace(/[\\{}_%&#$^~]/g, (ch) => (ch === '\\' ? '\\textbackslash ' : `\\${ch}`));
      const shown = `\\text{Reference: ${name}}`;
      // Found, though it needs more files: shown as found, as Mathcad does, with what's missing on hover.
      if (failed && outcome.partial) return { latex: shown, state: 'ok', note: failed };
      if (failed) return { latex: shown, state: 'stale', note: failed };
      // Its sheet's own settings differ: said beside it, as it may change answers, with how on hover.
      if (outcome?.note) return { latex: `${shown}\\ {\\scriptsize\\text{settings differ}}`, state: 'ok', note: outcome.note };
      return { latex: shown, state: 'ok', note: `Definitions from ${c.file} hold from here on` };
    }
    const outcome = this.doc.outcomes.get(region.id);
    const math = display(regionLatex(c)).replace(/=$/, '');
    const shows = c.k === 'eval' || (c.k === 'define' && c.shown);
    // The answer is a slot: clicking it chooses the unit it shows in. Its unit is marked apart from the
    // number, so editing the unit leaves the number in view.
    const answer = (result: string, unit?: string): string => {
      const tail = unit ? `\\ ${unit}` : '';
      const marked = tail && result.endsWith(tail) ? `${result.slice(0, -tail.length)}\\ \\htmlData{unitpart=1}{${unit}}` : result;
      return `${math}=\\htmlData{slot=unit}{${marked}}`;
    };
    if (region.disabled) return { latex: math, state: 'stale', note: 'Calculation is off for this region' };
    // Waiting for a file: the = stays, with a word saying so, rather than the answer seeming to vanish.
    if (outcome?.mathcad && outcome.needs && shows) {
      return { latex: `${math}=\\ {\\scriptsize\\text{needs a file}}`, state: 'stale', note: outcome.error ?? '' };
    }
    // A Mathcad feature to replace, such as a file function: grayed, with what to do instead.
    if (outcome?.mathcad) return { latex: math, state: 'stale', note: outcome.error ?? '' };
    const stored = c.stored;
    if (outcome?.error) {
      if (stored) {
        return { latex: answer(formatStored(stored, format)), state: 'stale', note: `Saved answer, not recomputed: ${outcome.error}` };
      }
      return { latex: math, state: 'error', note: outcome.error };
    }
    // While a calculation runs, or in EDIT mode after a change, an answer may be out of date, and must look it.
    const note = this.outdated(region.id);
    const current = note ? 'stale' : 'ok';
    if (shows && outcome?.value) return { latex: answer(outcome.value, outcome.unit), state: current, note };
    if (shows && !outcome && stored) return { latex: answer(formatStored(stored, format)), state: 'stale', note: 'Saved answer' };
    return { latex: math, state: 'ok', note: '' };
  }

  private symView(region: Region, c: Extract<Content, { k: 'sym' }>): { latex: string; state: 'ok' | 'error' | 'stale' | 'draft'; note: string } {
    const outcome = this.doc.outcomes.get(region.id);
    const math = display(regionLatex(c));
    if (region.disabled) return { latex: math, state: 'stale', note: 'Calculation is off for this region' };
    if (outcome?.error) return { latex: math, state: 'error', note: outcome.error };
    if (outcome?.unevaluated) return { latex: math, state: 'stale', note: 'No closed form was found' };
    if (outcome?.value) {
      const note = this.outdated(region.id);
      return { latex: `${math}${outcome.value}`, state: note ? 'stale' : 'ok', note };
    }
    if (c.stored) return { latex: `${math}${tex(c.stored)}`, state: 'stale', note: 'Saved answer' };
    return { latex: math, state: 'stale', note: this.doc.live ? 'Calculating' : 'Not calculated in EDIT mode. Switch to LIVE to calculate.' };
  }

  /** Why results on the page may be out of date, or '' if they're current. */
  private outdated(id: string): string {
    // While calculating, only what the calculation may change: the first region affected and those below.
    if (this.doc.computing) return this.doc.mayChange?.has(id) ? 'Calculating' : '';
    return this.doc.behind;
  }

  /**
   * Lays the sheet out for printing, when it's wider than a page and isn't set to print a single page width. Pages
   * print a column at a time, down the first column of pages and then down each column to its right, as the older
   * format does; but a column to the right prints only the pages with something on them, where the older format
   * printed blank ones. The first column prints every page down to its last used one, as before.
   *
   * Each region is moved, for print only, to the page it starts on. One that runs across a page's right edge is
   * trimmed there, and the rest of it is printed on the page to the right from a copy, clipped to that page: nothing
   * may reach past a page's width, or the browser shrinks the whole print. Undone by `finishPrint`; doing it again
   * starts over, so a print that never finished leaves nothing behind.
   */
  preparePrint(): void {
    this.finishPrint();
    const { page } = this.doc.ws;
    if (page.singleWidth === true) return;
    const W = page.width;
    const H = page.height;
    const k = pointsPerPixel();
    type Placed = { el: HTMLElement; left: number; top: number; right: number; bottom: number; drawn: number };
    const placed: Placed[] = [];
    for (const { region } of this.doc.items()) {
      const el = this.views.get(region.id);
      if (!el || el.offsetParent === null) continue;
      const left = parseFloat(el.style.left) || 0;
      const top = parseFloat(el.style.top) || 0;
      const box = el.getBoundingClientRect();
      // What's drawn, rather than the box, decides the pages a region is on: a text's box can reach well past its
      // words, and a plot's axis label can hang below its box.
      const ink = inkOf(el);
      placed.push({ el, left, top, right: left + (ink.right - box.left) * k, bottom: top + el.offsetHeight / PT, drawn: top + (ink.bottom - box.top) * k });
    }
    if (!placed.some((p) => p.right > W + 0.5)) return;
    const column = (x: number): number => Math.max(0, Math.floor(x / W));
    const row = (y: number): number => Math.max(0, Math.floor(y / H));
    // The rows printed in each column: the first column all down to its last used page, as before; the others only
    // the pages something reaches.
    const rows = new Map<number, Set<number>>([[0, new Set()]]);
    let last = 0;
    for (const p of placed) {
      if (p.left < W) last = Math.max(last, row(p.bottom - 0.01));
      for (let c = column(p.left); c <= column(p.right - 0.01); c++) {
        if (c === 0) continue;
        const set = rows.get(c) ?? new Set<number>();
        for (let r = row(p.top); r <= row(Math.max(p.bottom, p.drawn) - 0.01); r++) set.add(r);
        rows.set(c, set);
      }
    }
    for (let r = 0; r <= last; r++) rows.get(0)!.add(r);
    const slots = new Map<string, number>();
    let n = 0;
    for (const c of [...rows.keys()].sort((a, b) => a - b)) for (const r of [...rows.get(c)!].sort((a, b) => a - b)) slots.set(`${c},${r}`, n++);
    if (n > MAX_PRINT_PAGES) {
      this.doc.onProblem(`This sheet would print on ${n} pages, more than ${MAX_PRINT_PAGES}: only the first page width prints`);
      return;
    }
    // Where a run of pages in a column that print one after another ends, from a page in it: overhang past it is cut.
    const runEnd = (c: number, r: number): number => {
      let end = r;
      while (slots.get(`${c},${end + 1}`) === slots.get(`${c},${end}`)! + 1) end++;
      return (end + 1) * H;
    };
    const at = (c: number, r: number, y: number): number => slots.get(`${c},${r}`)! * H + y - r * H;
    const FAR = 100000;
    for (const p of placed) {
      const c = column(p.left);
      const r = row(p.top);
      const s = p.el.style;
      s.setProperty('--print-left', `${p.left - c * W}pt`);
      s.setProperty('--print-top', `${at(c, r, p.top)}pt`);
      // Cut at the page's right edge, and at the end of its run of pages: clipped, not narrowed, so words don't
      // wrap again. FAR is beyond any side that isn't cut.
      const room = p.right > (c + 1) * W ? (c + 1) * W - p.left : FAR;
      const end = runEnd(c, r);
      const low = Math.max(p.bottom, p.drawn) > end ? end - p.top : FAR;
      if (room !== FAR || low !== FAR) {
        s.setProperty('--print-clip', `polygon(${-FAR}pt ${-FAR}pt, ${room}pt ${-FAR}pt, ${room}pt ${low}pt, ${-FAR}pt ${low}pt)`);
        p.el.classList.add('print-clip');
      }
      // The rest of a region across a page's right edge, on each page it reaches.
      for (let d = c + 1; d <= column(p.right - 0.01); d++) {
        const end2 = runEnd(d, r);
        const clip = document.createElement('div');
        clip.className = 'print-copy';
        clip.style.left = '0';
        clip.style.top = `${at(d, r, p.top)}pt`;
        clip.style.width = `${Math.min(W, p.right - d * W)}pt`;
        clip.style.height = `${Math.min(Math.max(p.bottom, p.drawn), end2) - p.top}pt`;
        const copy = p.el.cloneNode(true) as HTMLElement;
        copy.removeAttribute('data-id');
        for (const inner of copy.querySelectorAll('[data-id]')) inner.removeAttribute('data-id');
        copy.classList.remove('selected', 'past-page', 'across-page', 'print-clip');
        copy.style.left = `${p.left - d * W}pt`;
        copy.style.top = '0';
        // A canvas's picture isn't part of its markup: it's drawn into the copy.
        const from = p.el.querySelectorAll('canvas');
        copy.querySelectorAll('canvas').forEach((cv, i) => cv.getContext('2d')?.drawImage(from[i]!, 0, 0));
        clip.appendChild(copy);
        this.sheet.appendChild(clip);
      }
    }
    this.sheet.style.setProperty('--print-pages', `${n * H}pt`);
    this.sheet.classList.add('laid');
  }

  /** Puts the sheet back as it shows on screen after printing. */
  finishPrint(): void {
    this.sheet.classList.remove('laid');
    this.sheet.style.removeProperty('--print-pages');
    this.sheet.querySelectorAll('.print-copy').forEach((n) => n.remove());
    for (const el of this.sheet.querySelectorAll<HTMLElement>('.print-clip')) el.classList.remove('print-clip');
  }

  private drawPages(): void {
    const { page } = this.doc.ws;
    const s = this.sheet.style;
    let bottom = page.height;
    let right = page.width;
    let printed = page.height;
    for (const { region } of this.doc.items()) {
      const el = this.views.get(region.id);
      const low = region.top + (el ? el.offsetHeight / PT : 0);
      const end = region.left + (el ? el.offsetWidth / PT : 0);
      bottom = Math.max(bottom, low);
      right = Math.max(right, end);
      // Anything past the page edge makes the browser shrink the whole print, so printing hides
      // regions beyond it and trims regions across it.
      el?.classList.toggle('past-page', region.left >= page.width);
      el?.classList.toggle('across-page', region.left < page.width && end > page.width);
      el?.style.setProperty('--room', `${page.width - region.left}pt`);
      // Printing covers the first page width, so regions past it don't add pages.
      if (region.left < page.width) printed = Math.max(printed, low);
    }
    // Worksheets run past the page edge sideways too, so the paper does as well.
    const across = Math.max(1, Math.ceil(right / page.width));
    s.width = `${across * page.width}pt`;
    s.setProperty('--print-width', `${page.width}pt`);
    const pages = Math.max(1, Math.ceil(bottom / page.height));
    // One more page than is used, so there's always somewhere to click. It doesn't print.
    s.height = `${(pages + 1) * page.height}pt`;
    s.setProperty('--print-height', `${Math.ceil(printed / page.height) * page.height}pt`);
    this.sheet.querySelectorAll('.pagebreak').forEach((n) => n.remove());
    for (let p = 1; p <= pages; p++) {
      const line = document.createElement('div');
      line.className = 'pagebreak';
      line.style.top = `${p * page.height}pt`;
      this.sheet.appendChild(line);
    }
    this.sheet.querySelectorAll('.pagecolumn').forEach((n) => n.remove());
    for (let c = 1; c <= across; c++) {
      const line = document.createElement('div');
      line.className = 'pagecolumn';
      line.style.left = `${c * page.width}pt`;
      this.sheet.appendChild(line);
    }
    document.documentElement.style.setProperty('--margin-left', `${page.margins.left}pt`);
    let style = document.getElementById('page-style') as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement('style');
      style.id = 'page-style';
      document.head.appendChild(style);
    }
    style.textContent = `@page { size: ${page.width}pt ${page.height}pt; margin: 0; }`;
  }

  private select(ids: Iterable<string>): void {
    const before = this.selected;
    this.selected = new Set(ids);
    for (const [id, el] of this.views) el.classList.toggle('selected', this.selected.has(id));
    // Plots show a resize handle when selected, so they redraw when that changes.
    const changed = new Set([...before, ...this.selected].filter((id) => before.has(id) !== this.selected.has(id)));
    if (changed.size > 0) this.draw(changed);
  }

  /**
   * The captions a plot or picture being dragged takes with it: for each, the text just under it and the axis names
   * it draws below itself, overlapping it across, that holds nothing but captions. Text across the page, or with words
   * besides, stays where it is. They move with it, and aren't selected.
   */
  private captionsOf(dragged: ReadonlySet<string>): string[] {
    const add: string[] = [];
    for (const id of dragged) {
      const item = this.doc.find(id);
      const el = this.views.get(id);
      if (item?.kind !== 'math' || (item.region.content.k !== 'plot' && item.region.content.k !== 'image') || !el) continue;
      const { left, top } = item.region;
      const [right, bottom] = [left + el.offsetWidth / PT, top + el.offsetHeight / PT];
      // A plot's axis names are drawn below its box: the caption goes under those.
      const sheet = this.sheet.getBoundingClientRect();
      const drawn = Math.max(bottom, ...[...el.querySelectorAll('[data-slot]')].map((c) => (c.getBoundingClientRect().bottom - sheet.top) * pointsPerPixel()));
      let best: { id: string; top: number } | null = null;
      for (const t of this.doc.ws.texts) {
        const view = this.views.get(t.id);
        if (!view || t.flow === true || dragged.has(t.id) || add.includes(t.id) || t.top < bottom - CAPTION_GAP || t.top > drawn + 2 * CAPTION_GAP) continue;
        if (t.left >= right || t.left + view.offsetWidth / PT <= left) continue;
        const blocks = textBlocksOf(t.blocks, t.text) ?? [];
        // Empty lines don't count; a run without words is math or a reference.
        const held = blocks.filter((b) => b.runs.some((r) => r.t === '' || r.t.trim() !== ''));
        if (held.length === 0 || !held.every((b) => isCaption(b.kind))) continue;
        if (!best || t.top < best.top) best = { id: t.id, top: t.top };
      }
      if (best) add.push(best.id);
    }
    return add;
  }

  /** The one selected region of a kind, for the Format menu. */
  selectedOf(kind: 'plot' | 'image'): Region | null {
    if (this.selected.size !== 1) return null;
    const item = this.doc.find([...this.selected][0]!);
    return item?.kind === 'math' && item.region.content.k === kind ? item.region : null;
  }

  /**
   * The selected text regions, or the one being typed in, for Format to style. Typing is finished first, and they
   * stay selected, so several styles can be given one after another.
   */
  selectedTexts(): TextRegion[] {
    const texts = this.textEdit ? [this.textEdit.region] : [...this.selected].flatMap((id) => {
      const item = this.doc.find(id);
      return item?.kind === 'text' ? [item.region] : [];
    });
    this.commitAll();
    // Finishing an empty one removes it.
    const kept = texts.filter((t) => this.doc.ws.texts.includes(t));
    this.select(kept.map((t) => t.id));
    return kept;
  }

  /** The math Format numbers: the selected regions, or the one being typed, when it's math on its own. */
  selectedEquations(): Region[] {
    const ids = this.editing?.kind === 'region' ? [this.editing.region.id] : [...this.selected];
    return ids.flatMap((id) => {
      const item = this.doc.find(id);
      return item?.kind === 'math' && numberable(item.region) && !this.inline.has(id) ? [item.region] : [];
    });
  }

  /** The selected regions that calculate a result: definitions and evaluations. */
  selectedResults(): Region[] {
    // While text is typed, the math chosen in its words, or being typed.
    const typed = this.editing?.kind === 'inline' ? [this.editing.id] : this.textEdit?.editor.selectedMath();
    return [...(typed ?? this.selected)].flatMap((id) => {
      const item = this.doc.find(id);
      return item?.kind === 'math' && (item.region.content.k === 'eval' || item.region.content.k === 'define') ? [item.region] : [];
    });
  }

  /** Where the next inserted thing goes: the click waiting for input, or the top of the page. */
  insertionPoint(): { left: number; top: number } {
    if (this.editing?.kind === 'region' && this.editor.value() === '') {
      const { region } = this.editing;
      this.dropEmpty(this.editing);
      return { left: region.left, top: region.top };
    }
    return { left: this.doc.ws.page.margins.left, top: this.doc.ws.page.margins.top };
  }

  /**
   * Puts an example's lines on the sheet, a region each, top to bottom: where math was about to be typed, or
   * else below everything. One step to undo. Returns the new regions' ids.
   */
  insertExample(lines: string[]): string[] {
    let at: { left: number; top: number };
    if (this.editing?.kind === 'region' && this.editor.value() === '') at = this.insertionPoint();
    else {
      this.commitAll();
      const top = this.sheet.getBoundingClientRect().top;
      let bottom = this.doc.ws.page.margins.top - 24;
      for (const el of this.views.values()) bottom = Math.max(bottom, (el.getBoundingClientRect().bottom - top) * pointsPerPixel());
      at = { left: this.doc.ws.page.margins.left, top: bottom + 24 };
    }
    const ids: string[] = [];
    let y = at.top + 8;
    this.doc.batch(() => {
      for (const line of lines) {
        const region = this.doc.addMath(at.left, Math.round(y / GRID) * GRID);
        this.doc.setMath(region, line);
        ids.push(region.id);
        // Room for the line's height: a matrix is taller by its rows.
        const rows = Math.max(1, ...[...line.matchAll(/\\begin\{pmatrix\}(.*?)\\end\{pmatrix\}/g)].map((m) => m[1]!.split('\\\\').length));
        y += Math.max(32, 16 * rows + 18);
      }
    });
    this.select(ids);
    requestAnimationFrame(() => this.views.get(ids[0]!)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    return ids;
  }

  /** Starts a plot where math was about to be typed. */
  insertPlot(): void {
    if (this.editing?.kind === 'region' && this.editor.value() === '') this.startPlotFromEmpty();
    else this.doc.onProblem('Click on the paper where it should go first');
  }

  /** Adds `■ := readImage("name")` for a file just loaded, with the name to type selected. */
  insertReadImage(source: string, fn = 'readImage'): void {
    const at = this.insertionPoint();
    const region = this.doc.addMath(at.left, at.top + 8);
    const quoted = source.replace(/[\\{}_%&#$^~]/g, (ch) => (ch === '\\' ? '\\textbackslash ' : `\\${ch}`));
    this.open(region, true);
    this.editor.field.setValue(`\\placeholder{}\\coloneq \\mathrm{${fn}}\\left(\\text{"${quoted}"}\\right)`, { silenceNotifications: true, mode: 'math' });
    this.editor.field.position = 0;
    this.editor.field.executeCommand('moveToNextPlaceholder');
  }

  /** Starts an image view where math was about to be typed. */
  insertImage(): void {
    if (!(this.editing?.kind === 'region' && this.editor.value() === '')) {
      this.doc.onProblem('Click on the paper where it should go first');
      return;
    }
    const at = this.insertionPoint();
    const region = this.doc.addImage(at.left, at.top);
    this.select([region.id]);
    this.openSlot(region, 'expr');
  }

  get selection(): Set<string> {
    return this.selected;
  }

  /** Undo acts on the sheet unless there's typing in progress for the editor to undo instead. */
  canUndo(): boolean {
    return !this.textEdit && !this.titleEdit && (!this.editor.isOpen || this.editor.value() === '');
  }

  /**
   * Outlines the region being calculated, as Mathcad does. Only once it has taken a moment, so a
   * quick sheet doesn't flicker.
   */
  private calculating(id: string | null): void {
    clearTimeout(this.calcTimer);
    this.sheet.querySelector('.region.calculating')?.classList.remove('calculating');
    if (id === null) return;
    this.calcTimer = setTimeout(() => this.views.get(id)?.classList.add('calculating'), CALC_BOX_DELAY);
  }

  /** Finishes any edit in progress. */
  commitAll(): void {
    this.commit('stay');
    this.commitText();
    this.commitTitle();
  }

  private placeCrosshair(x: number, y: number): void {
    this.crosshair.style.left = `${x}pt`;
    this.crosshair.style.top = `${y}pt`;
    this.crosshair.hidden = false;
  }

  /** A click is a region waiting for input: focus lands at once, so the first key arrives natively. */
  private beginAt(x: number, y: number): void {
    this.placeCrosshair(x, y);
    const region = this.doc.addMath(x, y);
    this.open(region, true);
  }

  /** `at`: where it was clicked, in the window, for the caret to go there rather than at the end. */
  private open(region: Region, isNew: boolean, at?: { x: number; y: number }): void {
    const el = this.views.get(region.id);
    const bottom = region.top + (el ? el.offsetHeight / PT : 0);
    this.editing = { kind: 'region', region, bottom, isNew };
    this.ghost.classList.remove('fresh', 'error');
    if (el) el.style.visibility = 'hidden';
    this.editor.show(region.left, region.top, regionLatex(region.content));
    if (at && el) this.editor.caretAt(at.x, at.y, el);
    // The answer stays in view, grayed, just after the math being edited, as in Mathcad, until the sheet
    // calculates again.
    const c = region.content;
    const value = this.doc.outcomes.get(region.id)?.value;
    if (value && (c.k === 'eval' || (c.k === 'define' && c.shown))) {
      this.ghost.innerHTML = render(value);
      this.ghost.hidden = false;
      this.placeGhost();
    }
  }

  /**
   * = calculates the math being typed at once, as if it were done, though it's still open to type a unit or change
   * it. Its answer shows just after it, and what's below that uses it calculates too. Each = while it's open, and
   * the edit once it's done, are one undo.
   */
  private evaluateNow(): void {
    const editing = this.editing;
    if (editing?.kind !== 'region') return;
    const latex = this.editor.value();
    // Unchanged since it was last calculated, or since it was opened, its answer is the one shown already.
    if (editing.live ? latex === editing.live.latex : !this.editor.edited()) return;
    editing.live = { latex, join: editing.live?.join ?? `live:${editing.region.id}:${++this.lives}`, pending: true };
    this.doc.batch(() => this.doc.setMath(editing.region, latex), editing.live.join);
  }

  /**
   * The answer of math calculated as it's typed, once it's in: black while the math is as calculated, grayed once
   * it's changed. Math that can't be read or calculated says why, as hovering over it would on the sheet.
   */
  private liveGhost(ids: Set<string> | null): void {
    const editing = this.editing;
    if (editing?.kind !== 'region' || !editing.live) return;
    const { live, region } = editing;
    // Its answer is in once this calculation sends it, or is done: until then the one held is the old one.
    if (live.pending && (!this.doc.computing || (this.doc.answering && ids?.has(region.id)))) live.pending = false;
    this.freshGhost();
    if (live.pending || this.outdated(region.id)) return;
    const c = editing.region.content;
    const outcome = this.doc.outcomes.get(editing.region.id);
    const problem = c.k === 'draft' ? `Can't read this yet: ${c.error}` : outcome?.error;
    const shows = c.k === 'eval' || (c.k === 'define' && c.shown);
    if (problem) this.ghost.textContent = problem;
    else if (shows && outcome?.value) this.ghost.innerHTML = render(outcome.value);
    else {
      this.ghost.hidden = true;
      return;
    }
    this.ghost.classList.toggle('error', !!problem);
    this.ghost.hidden = false;
    this.freshGhost();
    this.placeGhost();
  }

  /** The answer beside the editor is grayed unless it's the answer of the math as now typed. */
  private freshGhost(): void {
    const editing = this.editing?.kind === 'region' ? this.editing : undefined;
    const live = editing?.live;
    this.ghost.classList.toggle('fresh', !!live && !live.pending && this.editor.value() === live.latex && !this.outdated(editing!.region.id));
  }

  /** Keeps the grayed answer just after the editor as the math grows and shrinks. */
  private placeGhost(): void {
    if (this.ghost.hidden) return;
    requestAnimationFrame(() => {
      const sheet = this.sheet.getBoundingClientRect();
      const f = this.editor.field.getBoundingClientRect();
      const g = this.ghost.getBoundingClientRect();
      const k = pointsPerPixel();
      this.ghost.style.left = `${(f.right - sheet.left) * k + 2}pt`;
      this.ghost.style.top = `${(f.top + (f.height - g.height) / 2 - sheet.top) * k}pt`;
    });
  }

  /** Edits one part of a region in place, over the part itself. */
  private openSlot(region: Region, slot: Slot, at?: { x: number; y: number }): void {
    if (isTitleSlot(slot)) {
      this.openTitle(region, slot);
      return;
    }
    const el = this.views.get(region.id);
    const part = el?.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    const sheet = this.sheet.getBoundingClientRect();
    let latex = slotLatex(region.content, slot);
    let over: HTMLElement | null | undefined = part;
    let after = false;
    if (slot === 'unit') {
      // Only the unit is edited, over the unit itself, starting from the one it shows now, all selected so
      // typing replaces it. A plain number has no unit: the editor opens just after it.
      const shown = this.doc.outcomes.get(region.id)?.unit ?? '';
      if (!latex) latex = shown;
      over = part?.querySelector<HTMLElement>('[data-unitpart]');
      if (!over) {
        over = part;
        after = true;
      }
    }
    const box = (over ?? el)?.getBoundingClientRect();
    const k = pointsPerPixel();
    const left = box ? ((after ? box.right + 2 : box.left) - sheet.left) * k : region.left;
    const top = box ? (box.top - sheet.top) * k : region.top;
    this.editing = { kind: 'slot', region, slot };
    if (!after) over?.classList.add('editing');
    this.editor.show(left, top, latex, true);
    if (slot === 'unit' && latex) this.editor.selectAll();
    else if (at && !after && (over ?? el)) this.editor.caretAt(at.x, at.y, (over ?? el)!);
  }

  /** A title is plain text, so it's typed right where it shows, like a text region. */
  private openTitle(region: Region, slot: TitleSlot): void {
    const el = this.views.get(region.id)?.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    if (!el) return;
    el.textContent = titleText(region.content, slot);
    el.classList.remove('empty');
    el.classList.add('typing');
    el.contentEditable = 'plaintext-only';
    this.titleEdit = { region, slot, el };
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  }

  private commitTitle(): void {
    const edit = this.titleEdit;
    if (!edit) return;
    this.titleEdit = null;
    const { region, slot, el } = edit;
    el.contentEditable = 'false';
    el.classList.remove('typing');
    const text = (el.innerText ?? '').replace(/\s+/g, ' ').trim();
    const current = this.doc.find(region.id);
    const content = current?.kind === 'math' ? current.region.content : region.content;
    if (text !== titleText(content, slot)) this.doc.update(region, (c) => withTitle(c, slot, text));
    else this.draw(new Set([region.id]));
  }

  private commitSlot(region: Region, slot: Slot, next: 'stay' | 'below' | 'next'): void {
    const latex = this.editor.value();
    const changed = this.editor.edited();
    const following = NEXT_SLOT[slot];
    this.editor.close(next === 'next' && Boolean(following));
    this.editing = null;
    this.views.get(region.id)?.querySelector('[data-slot].editing, [data-unitpart].editing')?.classList.remove('editing');
    if (changed) {
      try {
        const content = withSlot(region.content, slot, latex);
        this.doc.update(region, () => content);
      } catch (err) {
        this.doc.onProblem(`Can't read that: ${(err as Error).message}`);
      }
    }
    if (next === 'next' && following) this.openSlot(region, following);
  }

  private startPlotFromEmpty(): void {
    const editing = this.editing;
    if (editing?.kind !== 'region') return;
    const { region } = editing;
    this.dropEmpty(editing);
    const plot = this.doc.addPlot(region.left, region.top);
    this.select([plot.id]);
    this.openSlot(plot, 'ys');
  }

  /**
   * Closes the editor on math emptied to start something else there. Math new to the sheet goes as if never typed;
   * math already on it, or calculated as it was typed, is removed, as one undo with any = typed in it.
   */
  private dropEmpty(editing: Extract<Editing, { kind: 'region' }>): void {
    const { region, isNew, live } = editing;
    this.editor.close();
    this.editing = null;
    this.crosshair.hidden = true;
    if (isNew && !live) this.doc.discard(region.id);
    else this.doc.batch(() => this.doc.remove(new Set([region.id])), live?.join);
  }

  private commit(next: 'stay' | 'below' | 'next'): void {
    this.commitOne(next);
    this.settleAnswers();
  }

  private commitOne(next: 'stay' | 'below' | 'next'): void {
    const editing = this.editing;
    if (!editing) return;
    if (editing.kind === 'inline') {
      this.commitInline(editing);
      return;
    }
    if (editing.kind === 'slot') {
      this.commitSlot(editing.region, editing.slot, next);
      return;
    }
    const { region, bottom, live } = editing;
    // Math calculated as it was typed is on the sheet already: it's kept or removed like any math there.
    const isNew = editing.isNew && !live;
    const latex = this.editor.value();
    // Calculated as typed, it's drawn again and kept clear of what's below even when it's back as it was opened.
    const changed = live ? true : this.editor.edited();
    // Where to start a region below: the editor's height is the math as typed, with the editor's padding.
    const height = this.editor.field.offsetHeight / PT;
    this.editor.close(next === 'below');
    this.editing = null;
    this.crosshair.hidden = true;
    const el = this.views.get(region.id);
    if (el) el.style.visibility = '';
    if (latex.trim() === '') {
      if (isNew) {
        this.doc.discard(region.id);
        this.draw(null);
      } else this.doc.batch(() => this.doc.remove(new Set([region.id])), live?.join);
    } else if (changed) {
      // As calculated already, it isn't read and calculated again, though it may now reach what's below.
      this.doc.batch(() => {
        if (latex !== live?.latex) this.doc.setMath(region, latex);
        this.separateBelow(region.id, bottom);
      }, live?.join);
    }
    if (next === 'below') this.beginAt(region.left, snap(region.alignY + Math.max(LINE, height)));
  }

  /**
   * Keeps what's below an edited region clear of it. The region is drawn now, as it will show, and measured
   * the way `bottom` was, so an edit that leaves it the same size moves nothing. Regions below move only if
   * it now reaches into them, and only far enough to clear it, all together so their layout holds.
   */
  private separateBelow(id: string, oldBottom: number): void {
    this.draw(new Set([id]));
    const el = this.views.get(id);
    const region = this.doc.find(id)?.region;
    if (!el || !region) return;
    const box = el.getBoundingClientRect();
    this.doc.separateBelow(id, oldBottom, region.top + el.offsetHeight / PT, (other) => {
      const b = this.views.get(other)?.getBoundingClientRect();
      return !!b && b.left < box.right && b.right > box.left;
    });
  }

  /**
   * Makes a change that may alter the height of text across the page, as one step to undo, and keeps what's below
   * each such region as far below it as it was, growing or shrinking. Text just written (`fresh`) instead only
   * pushes down what it now reaches, as edited math does: there may have been room left for it. Anything moved that
   * would then cross a page's end goes to the top of the next page, its row and all below it with it.
   */
  reflow(change: () => void, fresh?: string, heights?: Map<string, number>, join?: string): void {
    const was = new Map(this.doc.items().map(({ region }) => {
      const el = this.views.get(region.id);
      const height = heights?.get(region.id) ?? (el ? el.offsetHeight / PT : 0);
      return [region.id, { top: region.top, bottom: region.top + height, flow: 'flow' in region && region.flow === true }];
    }));
    this.doc.batch(() => {
      change();
      this.draw(null);
      const items = this.doc.items().filter((i) => was.has(i.region.id));
      const before = (i: Item) => was.get(i.region.id)!;
      items.sort((a, b) => before(a).top - before(b).top);
      const shift = (moved: Item[], dy: number): void => {
        this.doc.move(new Set(moved.map((i) => i.region.id)), 0, dy);
        for (const i of moved) this.drawItem(i, false);
      };
      const { height, margins } = this.doc.ws.page;
      const heightOf = (i: Item): number => (this.views.get(i.region.id)?.offsetHeight ?? 0) / PT;
      for (const item of items) {
        const { top, bottom, flow } = before(item);
        if (flow || (item.kind === 'text' && item.region.flow === true)) {
          this.drawItem(item, true);
          const below = items.filter((i) => i !== item && before(i).top >= bottom - 1);
          if (below.length === 0) continue;
          const grown = item.region.top + heightOf(item);
          const dy = item.region.id === fresh ? Math.max(0, grown + LINE / 2 - Math.min(...below.map((i) => i.region.top)))
            : heightOf(item) - (bottom - top);
          if (Math.abs(dy) > 0.5) shift(below, dy);
          continue;
        }
        const h = heightOf(item);
        const end = item.region.top + h;
        const p = Math.floor((end + margins.bottom) / height);
        if (Math.abs(item.region.top - top) < 0.5 || h > height - margins.top - margins.bottom) continue;
        if (p < 1 || end <= p * height - margins.bottom + 0.5 || item.region.top >= p * height + margins.top - 0.5) continue;
        const row = items.filter((i) => !before(i).flow && before(i).top < bottom && before(i).bottom > top);
        const rowTop = Math.min(...row.map((i) => before(i).top));
        const dy = p * height + margins.top - Math.min(...row.map((i) => i.region.top));
        shift(items.filter((i) => before(i).top >= rowTop), dy);
      }
    }, join);
  }

  /**
   * Opens math in the words of the text being typed, in the math editor laid over it. The words make room for it
   * as it grows.
   */
  private openInline(dom: HTMLElement, id: string, latex: string, at?: { x: number; y: number }): void {
    if (!this.textEdit || this.editing) return;
    const box = this.sheet.getBoundingClientRect();
    const r = dom.getBoundingClientRect();
    const k = pointsPerPixel();
    this.editing = { kind: 'inline', id, dom, latex };
    this.textEdit.editor.mathOpen = true;
    dom.style.visibility = 'hidden';
    this.editor.show((r.left - box.left) * k, (r.top - box.top) * k, latex);
    if (at) this.editor.caretAt(at.x, at.y, dom);
    this.roomForInline();
  }

  /** Keeps a space in the words as wide as the math being typed in them, and the editor over it as the words wrap. */
  private roomForInline(): void {
    if (this.editing?.kind !== 'inline') return;
    const { dom } = this.editing;
    dom.style.minWidth = `${this.editor.field.offsetWidth}px`;
    const box = this.sheet.getBoundingClientRect();
    const r = dom.getBoundingClientRect();
    const k = pointsPerPixel();
    this.editor.field.style.left = `${(r.left - box.left) * k}pt`;
    this.editor.field.style.top = `${(r.top - box.top) * k}pt`;
    this.pushBelow();
  }

  /** Math in text finished: back to the words just after it, and the text kept as it is so far, to calculate. */
  private commitInline(editing: Extract<Editing, { kind: 'inline' }>): void {
    // Opened and left as it was, it stays exactly as it was: the editor's own form of it may differ.
    const latex = this.editor.edited() ? this.editor.value() : editing.latex;
    this.editor.close();
    this.editing = null;
    editing.dom.style.visibility = '';
    editing.dom.style.minWidth = '';
    const edit = this.textEdit;
    if (!edit) return;
    edit.editor.mathOpen = false;
    edit.editor.setMath(editing.id, latex);
    this.saveText(false);
  }

  private startTextFromEmpty(): void {
    const editing = this.editing;
    if (editing?.kind !== 'region') return;
    const { region } = editing;
    this.dropEmpty(editing);
    this.draw(null);
    const text = this.doc.addText(region.left, region.alignY);
    // In a paper, text runs across the page. Its width is kept for versions that don't know that.
    if (this.doc.ws.textLook === 'paper') {
      text.flow = true;
      text.width = flowWidth(this.doc.ws.page) / 1.15;
    }
    this.draw(new Set([text.id]));
    this.openText(text);
  }

  /** The text being typed, for Format to act on its selected words. */
  get typing(): RichEditor | null {
    return this.textEdit?.editor ?? null;
  }

  private openText(region: TextRegion, at?: { x: number; y: number }): void {
    const el = this.views.get(region.id)!;
    const opened = el.offsetHeight / PT;
    const blocks = textBlocksOf(region.blocks, region.text) ?? plainBlocks(region.text);
    const inline = this.doc.inline();
    const latexOf = (id: string): string | undefined => {
      const math = inline.get(id)?.text === region.id ? this.doc.find(id)?.region : undefined;
      return math && 'content' in math ? regionLatex(math.content) : undefined;
    };
    // Text across the page pushes what's below it down as it grows.
    const below = region.flow === true ? this.doc.items().filter((i) => i.region.id !== region.id && i.region.top >= region.top + opened - 1).map((i) => i.region.id) : [];
    const host = document.createElement('div');
    el.replaceChildren(host);
    forgetText(el);
    el.classList.add('editing');
    // Drawn before the editor is made, as its math is drawn as it's made.
    this.textEdit = { region, el, editor: null as unknown as RichEditor, opened, base: 0, below, fresh: region.text === '' && !region.blocks, kept: false, join: `text ${region.id} ${++this.opened}` };
    const editor = new RichEditor(host, blocks, {
      changed: () => {
        this.pushBelow();
        // A heading or caption typed before a reference renumbers it at once, here and in other text.
        const was = this.numberKey();
        this.renumber();
        this.textEdit?.editor?.refreshRefs();
        if (this.numberKey() !== was) this.redrawOtherText();
      },
      mathView: (id, latex) => this.inlineView(region, id, latex),
      newId: () => this.doc.newId(),
      openMath: (dom, id, latex, at) => this.openInline(dom, id, latex, at),
      refText: (l) => this.refShown(l),
      refChoices: () => this.refChoices(region),
      labelTaken: (l) => this.numbers.labels.has(l),
    }, el, at, latexOf);
    this.textEdit.editor = editor;
    this.textEdit.base = el.offsetHeight / PT;
  }

  /**
   * Math in the words being typed: its region's own drawing, answer and all, while it's the math typed; otherwise the
   * math as typed, until the text is kept and it calculates.
   */
  private inlineView(text: TextRegion, id: string, latex: string): HTMLElement {
    const math = this.doc.find(id)?.region as Region | undefined;
    if (math && 'content' in math && math.inText === text.id && this.doc.inline().get(id)?.text === text.id && regionLatex(math.content) === latex) {
      const el = this.drawInline(id);
      if (el) return el;
    }
    const s = document.createElement('span');
    s.className = 'math-typed';
    s.innerHTML = render(display(latex || '\\placeholder{}'));
    return s;
  }

  /** Moves what's below text across the page by as much as it has grown while typing. It's moved for real when done. */
  private pushBelow(): void {
    const edit = this.textEdit;
    if (!edit || edit.below.length === 0) return;
    // New text only pushes what it reaches, as it will when done: there may have been room left for it.
    const tops = edit.below.flatMap((id) => {
      const item = this.doc.find(id);
      return item ? [item.region.top] : [];
    });
    const dy = edit.fresh ? Math.max(0, edit.region.top + edit.el.offsetHeight / PT + LINE / 2 - Math.min(...tops))
      : edit.el.offsetHeight / PT - edit.base;
    for (const id of edit.below) {
      const view = this.views.get(id);
      if (view) view.style.transform = Math.abs(dy) > 0.5 ? `translateY(${dy}pt)` : '';
    }
  }

  private commitText(): void {
    this.saveText(true);
  }

  /**
   * Keeps what's been typed in the region. When it's `done`, typing ends, and what's below text across the page moves
   * for real; otherwise, as math in it is finished, the text stays open, and what's kept now and when it's done is
   * one step to undo.
   */
  private saveText(done: boolean): void {
    const edit = this.textEdit;
    if (!edit) return;
    if (done && this.editing?.kind === 'inline') this.commitInline(this.editing);
    const { region, el, editor, opened, below } = edit;
    const pm = editor.view.state.doc;
    const typed = editor.blocks();
    const words = wordsOfDoc(pm);
    const maths = mathsOf(pm);
    const copies = copiesOf(pm);
    if (done) {
      this.textEdit = null;
      editor.destroy();
      for (const id of below) this.views.get(id)?.style.removeProperty('transform');
      el.classList.remove('editing');
      forgetText(el);
      if (!typed) this.doc.onProblem('This text is too long to keep its formatting, so only its words are kept');
    }
    const blocks = typed && isFormatted(typed) ? typed : null;
    const was = textBlocksOf(region.blocks, region.text);
    const mine = this.doc.inline();
    const sameMath = [...maths].every(([id, latex]) => {
      const math = mine.get(id)?.text === region.id ? this.doc.find(id)?.region : undefined;
      return !!math && 'content' in math && regionLatex(math.content) === latex;
    });
    const same = sameMath && words === region.text && JSON.stringify(blocks) === JSON.stringify(was && isFormatted(was) ? was : null);
    if (!done) {
      if (!same) {
        let renamed = new Map<string, string>();
        this.doc.batch(() => { renamed = this.doc.setTextAndMath(region, words, blocks, maths, copies); }, edit.join);
        editor.renameMath(renamed);
        // The editor holds each math as its region now reads, so it's drawn with its answer and compares the same.
        const now = new Map<string, string>();
        for (const id of mathsOf(editor.view.state.doc).keys()) {
          const math = this.doc.find(id)?.region;
          if (math && 'content' in math) now.set(id, regionLatex(math.content));
        }
        editor.syncMath(now);
        edit.kept = true;
      }
      return;
    }
    if (words.trim() === '' && maths.size === 0) {
      if (edit.kept) this.doc.batch(() => this.doc.remove(new Set([region.id])), edit.join);
      else this.doc.remove(new Set([region.id]));
    } else if (!same || edit.kept) {
      const fresh = edit.fresh ? region.id : undefined;
      this.freshText = fresh;
      this.reflow(() => this.doc.setTextAndMath(region, words, blocks, maths, copies), fresh, new Map([[region.id, opened]]), edit.join);
    } else this.draw(new Set([region.id]));
    this.settleAnswers();
  }

  private onDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target === this.editor.field) return;
    let view = target.closest<HTMLElement>('.region');
    // Math in a line of text is part of the text: a press there is on the text, and a click opens the math.
    const math = view?.classList.contains('inline') ? view.dataset.id : undefined;
    if (math) view = view!.parentElement?.closest<HTMLElement>('.region') ?? null;
    if (view && view === this.textEdit?.el) {
      // A click in the words finishes math being typed in them, and the editor takes it from there.
      if (this.editing?.kind === 'inline' && !target.closest('.inline-math')) this.commit('stay');
      return;
    }
    if (this.titleEdit && target.closest('[data-slot]') === this.titleEdit.el) return;
    // A Save button under a region is a button, not part of the region to select or drag.
    if (target.closest('.saves')) return;
    e.preventDefault();
    const p = this.point(e);
    this.commitAll();
    // Dragging across a surface plot turns it, rather than moving it.
    if (target.closest('.rotate-area') && view) {
      const item = this.doc.find(view.dataset.id!);
      if (item?.kind === 'math' && item.region.content.k === 'plot' && (item.region.content.view === 'surface' || item.region.content.view === 'vector')) {
        const was = item.region.content.view3d;
        const { azimuth, elevation } = was ?? DEFAULT_VIEW;
        this.select([item.region.id]);
        this.press = { kind: 'rotate', id: item.region.id, x: p.x, y: p.y, azimuth, elevation, was };
        view.classList.add('rotating');
        return;
      }
    }
    if (target.classList.contains('handle') && view) {
      const item = this.doc.find(view.dataset.id!);
      if (item?.kind === 'math' && (item.region.content.k === 'plot' || item.region.content.k === 'image')) {
        const { width, height } = item.region.content;
        this.press = { kind: 'resize', id: item.region.id, x: p.x, y: p.y, width, height };
        return;
      }
    }
    if (!view) {
      this.select([]);
      this.press = { kind: 'blank', x: p.x, y: p.y };
      this.beginAt(snap(p.x), snap(p.y));
      return;
    }
    const id = view.dataset.id!;
    if (e.shiftKey) {
      const next = new Set(this.selected);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      this.select(next);
      return;
    }
    if (!this.selected.has(id)) this.select([id]);
    // In math in text, only the answer is a slot of its own: a click there chooses its unit, as on the page.
    const slot = (math ? (target.closest('[data-slot="unit"]') ? 'unit' : null) : (target.closest<HTMLElement>('[data-slot]')?.dataset.slot ?? null)) as Slot | null;
    this.press = { kind: 'region', id, x: p.x, y: p.y, dragging: false, slot, ...(math ? { math } : {}) };
  }

  private onMove(e: MouseEvent): void {
    const press = this.press;
    if (!press) return;
    const p = this.point(e);
    const [dx, dy] = [p.x - press.x, p.y - press.y];
    const far = Math.hypot(dx, dy) * PT * getZoom() > DRAG_THRESHOLD;
    if (press.kind === 'rotate') {
      // Turned live as the pointer moves; the change is recorded once, on release.
      const item = this.doc.find(press.id);
      if (item?.kind === 'math' && item.region.content.k === 'plot') {
        item.region.content.view3d = rotated(press, dx, dy);
        this.draw(new Set([press.id]));
      }
      return;
    }
    if (press.kind === 'resize') {
      const el = this.views.get(press.id);
      const svg = el?.querySelector<HTMLElement | SVGElement>('.plot-svg, .frame');
      if (el) {
        el.style.width = `${Math.max(MIN_PLOT.width, press.width + dx)}pt`;
        el.style.height = `${Math.max(MIN_PLOT.height, press.height + dy)}pt`;
      }
      if (svg) svg.style.opacity = '0.4';
      return;
    }
    if (press.kind === 'region') {
      if (!press.dragging && !far) return;
      if (!press.dragging) press.with = this.captionsOf(this.selected);
      press.dragging = true;
      for (const id of [...this.selected, ...press.with ?? []]) {
        const el = this.views.get(id);
        if (el) el.style.transform = `translate(${dx}pt, ${dy}pt)`;
      }
      return;
    }
    if (!far && !this.marquee) return;
    if (!this.marquee) {
      // It was a drag across the paper, not a click: drop the waiting region and draw a box.
      this.commit('stay');
      this.marquee = document.createElement('div');
      this.marquee.id = 'marquee';
      this.sheet.appendChild(this.marquee);
    }
    const m = this.marquee.style;
    m.left = `${Math.min(p.x, press.x)}pt`;
    m.top = `${Math.min(p.y, press.y)}pt`;
    m.width = `${Math.abs(dx)}pt`;
    m.height = `${Math.abs(dy)}pt`;
  }

  private onUp(e: MouseEvent): void {
    this.release(e);
    this.settleAnswers();
  }

  private release(e: MouseEvent): void {
    const press = this.press;
    this.press = null;
    if (!press) return;
    const p = this.point(e);
    if (press.kind === 'rotate') {
      this.views.get(press.id)?.classList.remove('rotating');
      const item = this.doc.find(press.id);
      if (item?.kind === 'math' && item.region.content.k === 'plot') {
        const view3d = rotated(press, p.x - press.x, p.y - press.y);
        // Back to where it started first, so undo has the old view to return to.
        // A plot that had no view of its own is left without one, so a plain click changes nothing.
        if (press.was) item.region.content.view3d = press.was;
        else delete item.region.content.view3d;
        if (p.x !== press.x || p.y !== press.y) this.doc.update(item.region, (c) => (c.k === 'plot' ? { ...c, view3d } : c));
        else this.draw(new Set([press.id]));
      }
      return;
    }
    if (press.kind === 'resize') {
      const item = this.doc.find(press.id);
      if (item?.kind === 'math') {
        const width = Math.max(MIN_PLOT.width, snap(press.width + p.x - press.x));
        const height = Math.max(MIN_PLOT.height, snap(press.height + p.y - press.y));
        this.doc.update(item.region, (c) => (c.k === 'plot' || c.k === 'image' ? { ...c, width, height } : c));
      }
      return;
    }
    if (press.kind === 'blank') {
      if (!this.marquee) return;
      const box = this.marquee.getBoundingClientRect();
      this.marquee.remove();
      this.marquee = null;
      const inside = [...this.views].filter(([, el]) => {
        if (el.classList.contains('inline')) return false;
        const r = el.getBoundingClientRect();
        return r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
      });
      this.select(inside.map(([id]) => id));
      return;
    }
    const followers = press.kind === 'region' ? press.with ?? [] : [];
    for (const id of [...this.selected, ...followers]) {
      const el = this.views.get(id);
      if (el) el.style.transform = '';
    }
    if (press.dragging) {
      const dx = snap(p.x - press.x);
      const dy = snap(p.y - press.y);
      this.doc.move(new Set([...this.selected, ...followers]), dx, dy);
      return;
    }
    const inText = press.math ? this.doc.find(press.math) : undefined;
    const at = { x: e.clientX, y: e.clientY };
    if (inText?.kind === 'math' && press.slot) {
      this.select([]);
      this.openSlot(inText.region, press.slot, at);
      return;
    }
    const item = this.doc.find(press.id);
    if (item?.kind === 'math' && press.slot) {
      this.openSlot(item.region, press.slot, at);
      return;
    }
    if (item?.kind === 'math' && (item.region.content.k === 'plot' || item.region.content.k === 'image')) {
      this.select([press.id]);
      return;
    }
    this.select([]);
    if (item?.kind === 'math' && isEditable(item.region.content)) this.open(item.region, false, at);
    else if (item?.kind === 'text') {
      this.openText(item.region, at);
      if (press.math) this.textEdit?.editor.openMath(press.math, at);
    }
    else if (item) this.select([press.id]);
  }

  private onKey(e: KeyboardEvent): void {
    if (this.titleEdit) {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        this.commitTitle();
      }
      return;
    }
    if (this.textEdit) {
      if (this.editing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.commitText();
      }
      return;
    }
    if (this.editing) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected.size > 0) {
      e.preventDefault();
      this.doc.remove(new Set(this.selected));
    } else if (e.key === 'Escape') {
      this.select([]);
      this.doc.stop();
    }
  }
}

