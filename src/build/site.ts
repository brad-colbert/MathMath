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
 * Site extras: the one way a hosted copy of MathMath adds things of its own without changing the app. A build with
 * MATHMATH_SITE set to a folder holding `site.json` gets:
 *
 * - the extra Content Security Policy sources that file lists, in the page's policy and in `site/csp.txt`, for
 *   the host to send as a header too (a header and a <meta> policy both apply, so they must agree);
 * - its `script`, copied to `site/extras.js` and loaded by the page; it can fill `#site-slot`, a bar at the
 *   left of the desk, clear of the paper and of Help, that stays hidden and empty otherwise, and never prints;
 * - its `source`, a link to the source code shown in About, as the AGPL asks of a public service;
 * - its `home`, an HTML file of a paragraph or two of its own, shown in the splash, which the page carries as
 *   written (render/splash-card.ts); only a few plain elements are allowed (HOME_TAGS);
 * - its `links`, a row of links shown in the splash at every width, as to the site's own pages;
 * - its `examples`, where the splash's link to all the examples goes, as a page of its own, instead of the gallery.
 *
 * Without MATHMATH_SITE, a build is exactly as before. Runs in Node, from vite.config.ts, never in the app.
 *
 * site.json: { "csp": { "script-src": ["https://widgets.example"], "frame-src": ["https://widgets.example"] },
 *              "script": "extras.js", "source": "https://github.com/…", "home": "home.html",
 *              "links": [{ "text": "About", "href": "/about" }], "examples": "/examples/" }
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { SiteLink } from '../render/splash-card.js';

export interface SiteConfig {
  /** Extra sources for each policy directive, as "script-src": ["https://…"]. */
  csp?: Record<string, string[]>;
  /** A script in the site folder, loaded by the page after the app. */
  script?: string;
  /** Where the source code is, for About. */
  source?: string;
  /** An HTML file in the site folder: the site's own words in the splash. */
  home?: string;
  /** Links shown in the splash, in order. */
  links?: SiteLink[];
  /** Where the splash's link to all the examples goes, as the site's own page of them; left out, the gallery. */
  examples?: string;
}

export interface Site {
  dir: string;
  config: SiteConfig;
  /** The `home` file's HTML, checked. */
  home?: string;
}

/** The elements a site's `home` may use: words and links, nothing that runs or loads. Only `a` has an attribute, href. */
export const HOME_TAGS = new Set(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'a', 'strong', 'em', 'b', 'i', 'br', 'code']);
/** At most this many links, each with this many characters of text. */
const LINKS = { count: 8, text: 40 };

/** An address a site may link to: https://, or a path on this site. Never //host, which leaves it. */
export const isSiteHref = (href: string): boolean => /^https:\/\/[^\s"'<>`]+$/.test(href) || /^\/(?!\/)[^\s"'<>`\\]*$/.test(href);

/**
 * Checks a site's `home` HTML and returns it as given, or throws, naming what isn't allowed. It's refused rather than
 * cleaned, so what's built is what was written: only HOME_TAGS, closed in order, `a` with an href isSiteHref allows
 * and nothing else, entities by name or number, and no comments.
 */
export function checkHome(html: string): string {
  const open: string[] = [];
  const TOKEN = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+\s*=\s*"[^"]*")*)\s*(\/?)>|<|&(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);|&/g;
  for (const m of html.matchAll(TOKEN)) {
    const at = `site home, at character ${m.index}`;
    if (m[0] === '<') throw new Error(`${at}: a < that doesn't start an allowed element; write &lt;`);
    if (m[0] === '&') throw new Error(`${at}: a bare &; write &amp;`);
    if (m[0].startsWith('&')) continue;
    const [, close, name, attrs, self] = m;
    const tag = name!.toLowerCase();
    if (!HOME_TAGS.has(tag)) throw new Error(`${at}: <${tag}> isn't allowed; only ${[...HOME_TAGS].join(', ')}`);
    const given = [...attrs!.matchAll(/([a-zA-Z-]+)\s*=\s*"([^"]*)"/g)];
    if (close) {
      if (given.length) throw new Error(`${at}: a closing tag has attributes`);
      if (open.pop() !== tag) throw new Error(`${at}: </${tag}> doesn't close the element open there`);
      continue;
    }
    for (const [, attr, value] of given) {
      if (tag !== 'a' || attr!.toLowerCase() !== 'href') throw new Error(`${at}: <${tag}> can't have ${attr}; only <a> may, and only href`);
      if (!isSiteHref(value!)) throw new Error(`${at}: ${JSON.stringify(value)} must be an https:// address or a path on this site`);
    }
    if (tag === 'a' && given.length === 0) throw new Error(`${at}: <a> needs an href`);
    if (tag === 'br') continue;
    if (self) throw new Error(`${at}: <${tag}/> can't close itself`);
    open.push(tag);
  }
  if (open.length) throw new Error(`site home: <${open.at(-1)}> is never closed`);
  return html;
}

/** A file named in site.json, which must be in the site folder. */
function inFolder(at: string, key: string, name: unknown): string {
  if (typeof name !== 'string' || !name) throw new Error(`site.json: ${key} must name a file`);
  const path = resolve(at, name);
  const rel = relative(at, path);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`site.json: ${key} ${name} must be in ${at}`);
  if (!existsSync(path)) throw new Error(`site.json: no ${key} ${name} in ${at}`);
  return path;
}

/** Directives a site may add sources to. Others, such as base-uri, stay the app's. */
const OPEN = new Set(['script-src', 'style-src', 'img-src', 'font-src', 'connect-src', 'frame-src', 'child-src', 'media-src', 'worker-src']);

/** A source as a policy writes one: a scheme, a host, or a quoted keyword. Nothing that could end a directive. */
const SOURCE = /^(?:'[a-z-]+'|[a-z][a-z0-9+.-]*:|(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*\.)?[a-z0-9.-]+(?::\d+)?(?:\/[^\s;,"']*)?)$/i;

/** Reads the site folder, or null when MATHMATH_SITE isn't set. Throws on anything malformed, so a build stops. */
export function readSite(dir: string | undefined): Site | null {
  if (!dir) return null;
  const at = resolve(dir);
  const file = join(at, 'site.json');
  if (!existsSync(file)) throw new Error(`MATHMATH_SITE is ${at}, which has no site.json`);
  const config = JSON.parse(readFileSync(file, 'utf8')) as SiteConfig;
  for (const [directive, sources] of Object.entries(config.csp ?? {})) {
    if (!OPEN.has(directive)) throw new Error(`site.json: ${directive} can't be extended; only ${[...OPEN].join(', ')}`);
    if (!Array.isArray(sources)) throw new Error(`site.json: ${directive} must be a list of sources`);
    for (const s of sources) if (typeof s !== 'string' || !SOURCE.test(s)) throw new Error(`site.json: ${JSON.stringify(s)} isn't a policy source`);
  }
  if (config.script !== undefined) inFolder(at, 'script', config.script);
  if (config.source !== undefined && !/^https:\/\/[^\s"<>]+$/.test(config.source)) throw new Error('site.json: source must be an https:// address');
  const home = config.home === undefined ? undefined : checkHome(readFileSync(inFolder(at, 'home', config.home), 'utf8').trim());
  if (config.links !== undefined) {
    if (!Array.isArray(config.links) || config.links.length > LINKS.count) throw new Error(`site.json: links must be a list of at most ${LINKS.count}`);
    for (const l of config.links as unknown[]) {
      const { text, href, ...rest } = (typeof l === 'object' && l !== null ? l : {}) as Record<string, unknown>;
      if (Object.keys(rest).length) throw new Error(`site.json: a link has only text and href, not ${Object.keys(rest).join(', ')}`);
      if (typeof text !== 'string' || !text.trim() || text.length > LINKS.text) throw new Error(`site.json: a link's text must be 1 to ${LINKS.text} characters`);
      if (typeof href !== 'string' || !isSiteHref(href)) throw new Error(`site.json: ${JSON.stringify(href)} must be an https:// address or a path on this site`);
    }
  }
  if (config.examples !== undefined && (typeof config.examples !== 'string' || !isSiteHref(config.examples))) {
    throw new Error(`site.json: examples ${JSON.stringify(config.examples)} must be an https:// address or a path on this site`);
  }
  return { dir: at, config, ...(home !== undefined ? { home } : {}) };
}

/** The app's policy with a site's extra sources. A directive the app leaves to default-src starts from 'self'. */
export function mergeCsp(base: string, extra: Record<string, string[]> | undefined): string {
  if (!extra) return base;
  const directives = base.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]);
  for (const [name, sources] of Object.entries(extra)) {
    let d = directives.find((x) => x[0] === name);
    if (!d) directives.push((d = [name, "'self'"]));
    for (const s of sources) if (!d.includes(s)) d.push(s);
  }
  return directives.map((d) => d.join(' ')).join('; ');
}

/** The tag that loads the site's script, last in the body, after the app. */
export const SITE_SCRIPT_TAG = '<script src="/site/extras.js" defer></script>';

/** Copies the site's script and writes the policy for the host's header, into the built app. */
export function writeSiteFiles(site: Site, outDir: string, csp: string): void {
  const into = join(outDir, 'site');
  mkdirSync(into, { recursive: true });
  if (site.config.script) copyFileSync(join(site.dir, site.config.script), join(into, 'extras.js'));
  writeFileSync(join(into, 'csp.txt'), `${csp}\n`);
}
