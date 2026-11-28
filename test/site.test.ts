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

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkHome, isSiteHref, mergeCsp, readSite, writeSiteFiles } from '../src/build/site.js';
import { SPLASH_MARK, writeHome } from '../src/build/home.js';
import { SPLASH_KEY, splashCard } from '../src/render/splash-card.js';
import { CSP } from '../vite.config.js';

/** A site folder holding this site.json, an extras.js, and any other files given. */
function folder(config: unknown, files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'mathmath-site-'));
  writeFileSync(join(dir, 'site.json'), JSON.stringify(config));
  writeFileSync(join(dir, 'extras.js'), '// site script\n');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('site extras', () => {
  test('without MATHMATH_SITE, nothing changes', () => {
    expect(readSite(undefined)).toBeNull();
    expect(mergeCsp(CSP, undefined)).toBe(CSP);
  });
  test("a site's sources join the app's policy; a directive left to default-src starts from 'self'", () => {
    const csp = mergeCsp(CSP, { 'script-src': ['https://widgets.example.com'], 'frame-src': ['https://widgets.example.com'], 'img-src': ['https:', 'data:'] });
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval' https://widgets.example.com");
    expect(csp).toContain("img-src 'self' data: https:");
    expect(csp).toContain("frame-src 'self' https://widgets.example.com");
    // What the app locks down stays locked.
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
  });
  test('site.json is checked, so a bad one stops the build', () => {
    expect(() => readSite(join(tmpdir(), 'no-such-site-folder'))).toThrow(/no site.json/);
    expect(() => readSite(folder({ csp: { 'base-uri': ['https://x.example'] } }))).toThrow(/can't be extended/);
    expect(() => readSite(folder({ csp: { 'script-src': ["https://x.example; script-src *"] } }))).toThrow(/isn't a policy source/);
    expect(() => readSite(folder({ csp: { 'script-src': ['https://x.example" onload="'] } }))).toThrow(/isn't a policy source/);
    expect(() => readSite(folder({ script: 'missing.js' }))).toThrow(/no script/);
    expect(() => readSite(folder({ source: 'javascript:alert(1)' }))).toThrow(/https/);
    expect(readSite(folder({ csp: { 'script-src': ['https://*.widgets.example.com', "'unsafe-inline'"] }, script: 'extras.js', source: 'https://example.com/src' }))?.config.source).toBe('https://example.com/src');
  });
  test('the build gets the script and the policy for the host to send', () => {
    const site = readSite(folder({ script: 'extras.js' }))!;
    const out = mkdtempSync(join(tmpdir(), 'mathmath-dist-'));
    writeSiteFiles(site, out, "default-src 'self'");
    expect(readFileSync(join(out, 'site', 'extras.js'), 'utf8')).toBe('// site script\n');
    expect(readFileSync(join(out, 'site', 'csp.txt'), 'utf8')).toBe("default-src 'self'\n");
  });

  test("a site's own words in the splash: only plain elements and links, refused rather than cleaned", () => {
    const good = '<h2>About this copy</h2>\n<p>Free to use, <em>no sign-up</em>. See <a href="/about">About</a> or <a href="https://example.com/x?a=1&amp;b=2">this</a>.<br>Two &lt; three.</p>\n<ul><li><strong>One</strong></li><li><code>x</code></li></ul>';
    expect(checkHome(good)).toBe(good);
    const refused: [string, RegExp][] = [
      ['<script>alert(1)</script>', /<script> isn't allowed/],
      ['<p onclick="x()">a</p>', /can't have onclick/],
      ['<p class="x">a</p>', /can't have class/],
      ['<a href="javascript:alert(1)">a</a>', /https:\/\/ address or a path/],
      ['<a href="//evil.example/">a</a>', /https:\/\/ address or a path/],
      ['<a href="http://example.com/">a</a>', /https:\/\/ address or a path/],
      ['<a>a</a>', /needs an href/],
      ["<a href='/x'>a</a>", /doesn't start an allowed element/],
      ['<p>a <!-- b --></p>', /doesn't start an allowed element/],
      ['<p>a & b</p>', /bare &/],
      ['<p><em>a</p></em>', /doesn't close the element open there/],
      ['<p>a', /never closed/],
      ['<img src="/x.png">', /<img> isn't allowed/],
      ['<iframe src="/x"></iframe>', /<iframe> isn't allowed/],
    ];
    for (const [html, why] of refused) expect(() => checkHome(html), html).toThrow(why);
    expect(isSiteHref('/privacy')).toBe(true);
    expect(isSiteHref('https://example.com/a')).toBe(true);
    expect(isSiteHref('/\\evil.example')).toBe(false);
  });
  test('home and links are checked as site.json is read, and home must be a file in the site folder', () => {
    const site = readSite(folder({ home: 'home.html', links: [{ text: 'About', href: '/about' }, { text: 'Source', href: 'https://example.com/src' }] }, { 'home.html': '<p>Hello.</p>\n' }))!;
    expect(site.home).toBe('<p>Hello.</p>');
    expect(() => readSite(folder({ home: 'home.html' }, { 'home.html': '<p onclick="x">a</p>' }))).toThrow(/can't have onclick/);
    expect(() => readSite(folder({ home: '../site.json' }))).toThrow(/must be in/);
    expect(() => readSite(folder({ home: '/etc/passwd' }))).toThrow(/must be in/);
    expect(() => readSite(folder({ script: '../extras.js' }))).toThrow(/must be in/);
    expect(() => readSite(folder({ home: 'nope.html' }))).toThrow(/no home nope.html/);
    expect(() => readSite(folder({ links: [{ text: 'x', href: 'javascript:1' }] }))).toThrow(/https:\/\/ address or a path/);
    expect(() => readSite(folder({ links: [{ text: '', href: '/x' }] }))).toThrow(/text must be/);
    expect(() => readSite(folder({ links: [{ text: 'x', href: '/x', target: '_top' }] }))).toThrow(/only text and href/);
    expect(() => readSite(folder({ links: Array.from({ length: 9 }, () => ({ text: 'x', href: '/x' })) }))).toThrow(/at most 8/);
  });
  test('index.html carries the splash, the gallery as links and the site\'s words, and the script that hides it first', () => {
    const site = readSite(folder({ home: 'home.html', links: [{ text: 'Privacy', href: '/privacy' }], source: 'https://example.com/src' }, { 'home.html': '<p>Our own words.</p>' }));
    const html = writeHome(`<head><title>MathMath</title></head><body>${SPLASH_MARK}</body>`, {
      version: '9.9.9', base: '/', site, convert: (l) => `<span class="m">${l}</span>`,
      examples: [{ slug: 'beam', title: 'A beam & a shelf', summary: 'Sag <and> stress.', featured: true }, { slug: 'wall', title: 'A wall', summary: 'Heat.' }],
    });
    expect(html).toContain('<title>MathMath</title>\n    <script src="/boot.js"></script>\n    <style>html.splash-off #splash { display: none; }</style>');
    expect(html).toContain('<div id="splash" role="dialog"');
    // Only the featured examples as cards; then a link to them all, which the app opens as its gallery.
    expect(html).toContain('<a class="example-link" data-slug="beam" href="/?example=beam" title="Sag &lt;and&gt; stress."><span class="title">A beam &amp; a shelf</span>');
    expect(html).toContain('<span class="summary">Sag &lt;and&gt; stress.</span>');
    expect(html).not.toContain('data-slug="wall"');
    expect(html).toContain('<a class="all-examples" data-gallery href="/?examples">All 2 examples →</a>');
    // A site can send that link to a page of its own.
    const own = readSite(folder({ examples: '/examples/' }));
    const ownHtml = writeHome(`<head><title>MathMath</title></head><body>${SPLASH_MARK}</body>`, { version: '1', base: '/', site: own, convert: (l) => l, examples: [{ slug: 'beam', title: 'B', summary: 'S.' }] });
    expect(ownHtml).toContain('<a class="all-examples" href="/examples/">All 1 example →</a>');
    expect(() => readSite(folder({ examples: '//elsewhere.example/' }))).toThrow(/examples "\/\/elsewhere.example\/" must be/);
    expect(html).toContain('<div class="site-home"><p>Our own words.</p></div>');
    expect(html).toContain('<a href="/privacy">Privacy</a>');
    expect(html).toContain('href="https://example.com/src"');
    expect(html).toContain('MathMath 9.9.9 is free software');
    expect(() => writeHome('<body></body>', { version: '1', base: '/', site: null, convert: (l) => l, examples: [] })).toThrow(/no <!-- splash -->/);
    // Without a site, no site parts.
    const plain = splashCard({ version: '1', source: '', base: '/', math: (l) => l, featured: [], count: 0 });
    expect(plain).not.toMatch(/site-home|site-links|site-source|examples-grid|all-examples/);
  });
  test('the script that hides the splash before the page is drawn reads the key the app keeps the choice under', () => {
    const boot = readFileSync(new URL('../public/boot.js', import.meta.url), 'utf8');
    expect(boot).toContain(`localStorage.getItem('${SPLASH_KEY}') === 'off'`);
    expect(boot).toContain("classList.add('splash-off')");
  });
});
