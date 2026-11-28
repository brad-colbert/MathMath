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
 * The splash screen's content, as HTML: what MathMath is, a worked example, a few examples and the notices. The build
 * writes it into index.html, so the page says what MathMath is before any script runs, and the app takes that
 * markup over when it starts (ui/splash.ts). Runs in Node too, so math comes drawn by the caller.
 */
import { escapeHtml as esc } from './drawn.js';

/** Where the viewer's choice not to see the splash is kept, in this browser. public/boot.js reads it too. */
export const SPLASH_KEY = 'mathmath.splash';

/** Giac, the algebra engine, and the published source of the build MathMath runs (README, "Third-party software"). */
export const GIAC_HOME = 'https://www-fourier.univ-grenoble-alpes.fr/~parisse/giac.html';
export const GIAC_SOURCE = 'https://www-fourier.univ-grenoble-alpes.fr/~parisse/debian/dists/stable/main/source/giac_2.0.0-14.tar.gz';

/** A link a hosted copy adds to the splash (site.json `links`). */
export interface SiteLink { text: string; href: string }

export interface SplashParts {
  version: string;
  /** Where the source code is, for a hosted copy; '' for none. */
  source: string;
  /** The app's base address, as `/`. */
  base: string;
  /** Math as HTML, from LaTeX. */
  math: (latex: string) => string;
  /** The examples shown as cards, linked by address: those marked featured. */
  featured: readonly { slug: string; title: string; summary: string }[];
  /** How many examples there are in all, for the link to them; 0 for no link. */
  count: number;
  /** Where that link goes: a hosted copy's own page of examples (site.json `examples`). Left out, the gallery. */
  allExamples?: string;
  /** A hosted copy's own words, HTML already checked (src/build/site.ts). */
  home?: string;
  /** A hosted copy's own links. */
  links?: readonly SiteLink[];
}

/** The address that opens an example. */
export const exampleHref = (base: string, slug: string): string => `${base}?example=${encodeURIComponent(slug)}`;

/** An address off this site opens beside the app, so the worksheet stays. */
const away = (href: string): string => (/^https:/.test(href) ? ' target="_blank" rel="noopener"' : '');

/** The card inside the splash. */
export function splashCard(p: SplashParts): string {
  const notices = (file: string): string => `${p.base}licenses/${file}`;
  // A few examples as cards, then the rest: the gallery, opened by the app, or the site's own page.
  const all = p.count === 0 ? '' : p.allExamples
    ? `<a class="all-examples" href="${esc(p.allExamples)}"${away(p.allExamples)}>All ${p.count} example${p.count === 1 ? '' : 's'} →</a>`
    : `<a class="all-examples" data-gallery href="${esc(`${p.base}?examples`)}">All ${p.count} example${p.count === 1 ? '' : 's'} →</a>`;
  const gallery = p.featured.length === 0 && !all ? '' : `
        <div class="examples-head"><h2>Examples</h2>${all}</div>
        <ul class="examples-grid">${p.featured.map((x) => `
          <li><a class="example-link" data-slug="${esc(x.slug)}" href="${esc(exampleHref(p.base, x.slug))}" title="${esc(x.summary)}"><span class="title">${esc(x.title)}</span>
            <span class="summary">${esc(x.summary)}</span></a></li>`).join('')}
        </ul>`;
  const links = p.links?.length ? `
        <nav class="site-links" aria-label="This site">${p.links.map((l) => `<a href="${esc(l.href)}"${away(l.href)}>${esc(l.text)}</a>`).join(' · ')}</nav>` : '';
  return `
      <div class="card">
        <div class="head">
          <h1 id="splash-title"><img src="${p.base}favicon.svg" alt="" width="40" height="40"> MathMath</h1>
          <p class="name-math">${p.math('\\mathrm{MathMath}=\\mathrm{Math}^{2}')}</p>
        </div>
        <p class="tagline">So good we named it twice.</p>
        <p>Write math the way you would on paper. MathMath works it out as you type, keeps your units honest,
          solves, plots and simplifies, and opens your Mathcad worksheets too. All in the browser.</p>
        <div class="paper" aria-label="An example">
          <div>${p.math('d\\coloneq 100\\cdot \\mathrm{m}')}<span class="gap"></span>${p.math('t\\coloneq 9.58\\cdot \\mathrm{s}')}</div>
          <div>${p.math('\\frac{d}{t}=10.438\\ \\frac{\\mathrm{m}}{\\mathrm{s}}')}<span class="note">a world record, checked</span></div>
          <div>${p.math('d+t=')}<span class="note error">metres plus seconds? Caught it. You're welcome.</span></div>
        </div>
        <noscript><p class="hint">MathMath runs in the browser, so it needs JavaScript turned on to calculate.</p></noscript>
        <div class="actions">
          <button type="button" class="start">Start calculating</button>
          <button type="button" class="try">Try an example</button>
          <label><input type="checkbox" class="at-start" checked> Show this when MathMath opens</label>
        </div>
        <p class="hint start-hint">Click on the paper and type. F1 opens help any time.</p>${p.home ? `
        <div class="site-home">${p.home}</div>` : ''}${gallery}${links}
        <div class="legal">
          <p>© 2026 Pelican Labs, LLC. MathMath ${esc(p.version)} is free software under the GNU Affero General
          Public License, version 3 or later, with no warranty.${p.source ? ` <a class="site-source" href="${esc(p.source)}" target="_blank" rel="noopener">Source code</a>.` : ''}</p>
          <details class="notices"><summary>Third-party notices</summary>
          <p>Exact answers come from <a class="giac" href="${GIAC_HOME}" target="_blank" rel="noopener">Giac</a>, by
          Bernard Parisse, Renée De Graeve and others, free software under the GNU General Public License, version 3
          or later: <a class="giac-source" href="${GIAC_SOURCE}" target="_blank" rel="noopener">its source code</a>.
          Bessel functions of a complex argument are a port of D. E. Amos's library by way of SciPy, under the BSD
          license: <a class="amos-license" href="${notices('amos.txt')}" target="_blank" rel="noopener">its notices</a>.
          Eigenvalues and singular values are ports of LAPACK routines, under the BSD license:
          <a class="lapack-license" href="${notices('lapack.txt')}" target="_blank" rel="noopener">its notice</a>.
          loess is a port of Cleveland, Grosse and Shyu's program, copyright AT&amp;T, used by permission:
          <a class="loess-license" href="${notices('loess.txt')}" target="_blank" rel="noopener">its notice</a>.
          Text is typed with ProseMirror, by Marijn Haverbeke and others, under the MIT license:
          <a class="prosemirror-license" href="${notices('prosemirror.txt')}" target="_blank" rel="noopener">its notice</a>.
          Math is typed and drawn with MathLive, by Arno Gourdol, under the MIT license, in the KaTeX fonts by Design
          Science and Khan Academy, under the SIL Open Font License:
          <a class="mathlive-license" href="${notices('mathlive.txt')}" target="_blank" rel="noopener">their notices</a>.
          Accented letters, Greek and Cyrillic in Paper style are in CMU Serif, by Andrey V. Panov, under the SIL Open
          Font License: <a class="cmu-license" href="${notices('cmu.txt')}" target="_blank" rel="noopener">its notice</a>.
          Mathcad is a trademark of PTC Inc. MathMath is not affiliated with or endorsed by PTC.</p>
          </details>
        </div>
      </div>`;
}

/** The whole splash, as index.html carries it: shown unless public/boot.js has marked the page splash-off. */
export const splashElement = (p: SplashParts): string =>
  `<div id="splash" role="dialog" aria-modal="true" aria-labelledby="splash-title">${splashCard(p)}\n    </div>`;
