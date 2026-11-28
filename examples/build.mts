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
 * Writes the example worksheets the app's gallery opens, into public/examples: one .mathmath for each sheet in
 * examples/sheets, and index.json listing them. Run `npm run examples` after changing one; a test checks the
 * written files are current. index.json gives each one's title, summary and description.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildAll } from './index.js';

const out = new URL('../public/examples/', import.meta.url);
mkdirSync(out, { recursive: true });
const built = buildAll();
for (const b of built) writeFileSync(new URL(`${b.slug}.mathmath`, out), b.text);
writeFileSync(new URL('index.json', out), `${JSON.stringify(built.map(({ slug, title, summary, description, featured }) => ({ slug, title, summary, description, ...(featured ? { featured } : {}) })), null, 2)}\n`);
console.log(`${built.length} examples`);
