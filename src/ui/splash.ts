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
 * The splash screen: what MathMath is, in a few lines, with a worked example, the gallery and the copyright. It shows
 * when the app opens, unless the viewer has turned it off, and again from the version on the toolbar or from Help.
 * The page comes with it, written in by the build (render/splash-card.ts), so it reads the same with no script; the
 * app takes that markup over here.
 */
import { mathMarkup } from './markup.js';
import { SPLASH_KEY, splashCard } from '../render/splash-card.js';

/** The viewer's choice, kept in this browser. Storage can be missing or refuse, so it never throws. */
const remembered = (): boolean => {
  try {
    return localStorage.getItem(SPLASH_KEY) !== 'off';
  } catch {
    return true;
  }
};
const remember = (show: boolean): void => {
  try {
    if (show) localStorage.removeItem(SPLASH_KEY);
    else localStorage.setItem(SPLASH_KEY, 'off');
  } catch {
    // Not kept: it will show again next time.
  }
};

/** A plain click: one with a key held, or another button, is the browser's, as for a new tab. */
const plainClick = (e: MouseEvent): boolean => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;

export class Splash {
  readonly el: HTMLDivElement = document.createElement('div');
  /** Called for Try an example; the splash closes first. */
  onExamples: () => void = () => {};
  /** Called with an example's name when its link is clicked; the splash closes first. */
  onExample: (slug: string) => void = () => {};
  private start: HTMLButtonElement;
  private try: HTMLButtonElement;
  private atStart: HTMLInputElement;
  private before: Element | null = null;

  constructor(version: string, source = '') {
    const given = document.getElementById('splash');
    if (given instanceof HTMLDivElement) this.el = given;
    else {
      this.el.id = 'splash';
      this.el.setAttribute('role', 'dialog');
      this.el.setAttribute('aria-modal', 'true');
      this.el.setAttribute('aria-labelledby', 'splash-title');
      this.el.innerHTML = splashCard({ version, source, base: import.meta.env.BASE_URL, math: mathMarkup, featured: [], count: 0 });
      document.body.appendChild(this.el);
    }
    // Shown from here on only when opened; public/boot.js hid it before the page was drawn, where it wasn't wanted.
    this.el.hidden = true;
    document.documentElement.classList.remove('splash-off');
    this.start = this.el.querySelector<HTMLButtonElement>('.start')!;
    this.atStart = this.el.querySelector<HTMLInputElement>('.at-start')!;
    this.try = this.el.querySelector<HTMLButtonElement>('.try')!;
    this.start.addEventListener('click', () => this.close());
    this.try.addEventListener('click', () => {
      this.close();
      this.onExamples();
    });
    this.atStart.addEventListener('change', () => remember(this.atStart.checked));
    // An example's link opens it here, without loading the page again, and the link to them all opens the gallery,
    // unless a hosted copy points it at a page of its own.
    this.el.addEventListener('click', (e) => {
      if (!plainClick(e)) return;
      const a = (e.target as Element).closest<HTMLAnchorElement>('a.example-link, a.all-examples[data-gallery]');
      if (!a) return;
      e.preventDefault();
      this.close();
      if (a.classList.contains('all-examples')) this.onExamples();
      else if (a.dataset.slug) this.onExample(a.dataset.slug);
    });
    // A click outside the card, or Esc or Enter, closes it too.
    this.el.addEventListener('mousedown', (e) => {
      if (e.target === this.el) this.close();
    });
    this.el.addEventListener('keydown', (e) => {
      // Enter on a link or a control, the notices' summary among them, is that one's; anywhere else it closes the card, as Start does.
      const own = (e.target as Element).closest?.('a[href], button, input, summary');
      if (e.key === 'Escape' || (e.key === 'Enter' && (!own || own === this.start))) {
        e.preventDefault();
        this.close();
      }
      // Tab stays in the card, through its controls and links.
      if (e.key === 'Tab') {
        const stops = [...this.el.querySelectorAll<HTMLElement>('button, input, summary, a[href]')].filter((x) => x.offsetParent !== null);
        const at = stops.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length]!.focus();
      }
      e.stopPropagation();
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  /** Shows it when the app opens, unless the viewer turned that off. */
  atLaunch(): void {
    if (remembered()) this.open();
  }

  open(): void {
    this.before = document.activeElement;
    this.atStart.checked = remembered();
    this.el.hidden = false;
    this.start.focus();
  }

  close(): void {
    this.el.hidden = true;
    if (this.before instanceof HTMLElement) this.before.focus();
  }
}
