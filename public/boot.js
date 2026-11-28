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

// Run before the page is drawn: the splash the page carries stays hidden when it won't be wanted, so it never shows
// for a moment before the app starts. That's when the viewer has turned it off (the key is render/splash-card.ts's
// SPLASH_KEY), or the address opens a shared worksheet, an example or the gallery. The app shows it again when it's opened.
(() => {
  let off = /[?&](?:gist|example)=|[?&]examples(?:[=&]|$)/.test(location.search) || /^#example=/.test(location.hash);
  try {
    if (localStorage.getItem('mathmath.splash') === 'off') off = true;
  } catch {
    // Storage refused: the splash shows, as on a first visit.
  }
  if (off) document.documentElement.classList.add('splash-off');
})();
