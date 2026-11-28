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
 * Words in the page itself: the build writes the splash (render/splash-card.ts) into index.html, with the gallery as
 * links and a hosted copy's own words and links, so the page says what MathMath is with no script run. Before it, in
 * the head, public/boot.js, which hides it before it's drawn when it won't be wanted. Runs in Node, from
 * vite.config.ts.
 */
import { readFileSync } from 'node:fs';
import { splashElement } from '../render/splash-card.js';
import { drawnStrings } from '../render/drawn.js';
import type { Site } from './site.js';

/** Where index.html has the splash written in. */
export const SPLASH_MARK = '<!-- splash -->';

/** An example as public/examples/index.json lists it. */
export interface Listed { slug: string; title: string; summary: string; featured?: true }

/** The gallery as public/examples/index.json lists it. */
export function galleryOf(file: string | URL): Listed[] {
  return (JSON.parse(readFileSync(file, 'utf8')) as Listed[])
    .map(({ slug, title, summary, featured }) => ({ slug, title, summary, ...(featured === true ? { featured } : {}) }));
}

export interface HomeParts {
  version: string;
  base: string;
  site: Site | null;
  examples: readonly Listed[];
  /** MathLive's convertLatexToMarkup, from its Node build. */
  convert: (latex: string) => string;
}

/** index.html with the splash and the script that may hide it written in. */
export function writeHome(html: string, p: HomeParts): string {
  if (!html.includes(SPLASH_MARK)) throw new Error(`index.html has no ${SPLASH_MARK}`);
  const splash = splashElement({
    version: p.version,
    source: p.site?.config.source ?? '',
    base: p.base,
    math: (latex) => p.convert(drawnStrings(latex)),
    featured: p.examples.filter((x) => x.featured === true),
    count: p.examples.length,
    ...(p.site?.config.examples !== undefined ? { allExamples: p.site.config.examples } : {}),
    ...(p.site?.home !== undefined ? { home: p.site.home } : {}),
    ...(p.site?.config.links ? { links: p.site.config.links } : {}),
  });
  return html
    // The rule that hides it is here too, not only in the app's stylesheet, which a development server adds by script.
    .replace('</title>', `</title>\n    <script src="${p.base}boot.js"></script>\n    <style>html.splash-off #splash { display: none; }</style>`)
    .replace(SPLASH_MARK, splash);
}
