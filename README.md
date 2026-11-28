# MathMath

An open-source, web-based engineering math application with a WYSIWYG paper interface. Math, text
and plots sit anywhere on the page, and live math reads like handwritten notes.

**Status: early development.** You can write, calculate, save and print worksheets, but expect rough edges.

## Everything runs in your browser

All the computing happens on your own computer, in the browser. The server only sends the app's files
(the page, its scripts and the algebra engine) and does no calculation.

- **Calculation:** numbers, units, programs and plot data are worked out in a background thread of the page.
  Symbolic algebra runs in a second thread, in Giac compiled to WebAssembly. Plots are drawn in the page.
- **Your worksheets stay with you:** opening and saving use files on your computer, and nothing is uploaded
  or kept on the server. The app makes outside requests only when you ask: loading a picture from a web
  address, which your browser fetches from that site directly, or opening a worksheet shared as a GitHub
  gist, which it reads from GitHub.
- **Speed depends on your machine, not the server's:** a large sheet calculates as fast as the computer
  running the browser allows, and one small server can serve many people.

## Development

Requires Node 22 or later.

```sh
scripts/setup.sh    # create generated folders and install dependencies
npm run dev         # run the app
npm test
npm run test:e2e    # browser tests on the production build
npm run build
```

The worksheets in Examples are written as code, in `examples/sheets`. After changing one, run
`npm run examples` to rewrite `public/examples`; `npm test` fails while those files are out of date.

To check the engine against results stored in a folder of `.xmcd` worksheets, and to compare ways of
running programs:

```sh
MATHMATH_CORPUS=/path/to/worksheets npm run scoreboard
MATHMATH_CORPUS=/path/to/worksheets npm run roundtrip
npm run bench
```

Use `scripts/setup.sh` rather than a bare `npm install` on a first checkout. It fetches the algebra
engine. If the checkout is inside a Dropbox folder, it also marks generated folders as ignored before they
fill, and `npm test` and `npm run build` then stop with an error if a mark goes missing. Outside Dropbox,
none of this applies.

## Deploying

The app is static: all calculation runs in the browser, and the server only sends files. `deploy/` builds a
Docker image that serves it with nginx over HTTPS, and deploys a committed version to a server over ssh.

```sh
cp deploy/.env.example deploy/.env   # the ssh host, folder, port and certificate names
deploy/deploy.sh                     # the latest tag; or name a tag, branch or commit
deploy/deploy.sh --working           # the working copy, to try a change before committing it
MATHMATH_URL=https://host:port/ MATHMATH_CA=ca.crt npm run test:deployed   # smoke test in a browser
```

Only files git tracks (or, with `--working`, new files it doesn't ignore) are sent, and the server never needs
access to the repository. It must be HTTPS: opening and saving files and the clipboard need a secure context.
`deploy/make-certs.sh` signs a certificate with a private CA on the server, creating one the first time;
import its `ca.crt` into each browser, trusted for websites. The content security policy in `vite.config.ts`
is sent as a header on every file, because the calculation worker takes its policy from its own script.

## Third-party software

Symbolic evaluation uses [Giac](https://www-fourier.univ-grenoble-alpes.fr/~parisse/giac.html), a computer
algebra system by Bernard Parisse, Renée De Graeve and others, licensed under the GNU General Public License,
version 3 or later. `scripts/setup.sh` downloads its WebAssembly build, and the app runs it unchanged in a Web
Worker. About shows Giac's name, license and source link.

- **The build.** `giacwasm.js` from <https://www-fourier.univ-grenoble-alpes.fr/~parisse/giacjs/giacwasm.js>
  (19,016,229 bytes, last modified upstream 2025-10-22), pinned by SHA256 in `scripts/fetch-giac.mjs`:
  `a39869bb02000d0baaf8a24907a57552ab4b63f1944b53c222db8fba2840cb7c`. Asked with `version()`, it reports
  `giac 1.9.0-xx`: built from the 1.9.0 series, with the exact patch level not recorded in the build. (The
  `1.6.0` in that folder's `package.json` is the version of the JavaScript wrapper, not of Giac.)
- **Its source.** Giac's author distributes this identical file, byte for byte, as `doc/giacwasm.js` inside the
  Giac 2.0.0 source package `giac_2.0.0-14.tar.gz`, at
  <https://www-fourier.univ-grenoble-alpes.fr/~parisse/debian/dists/stable/main/source/giac_2.0.0-14.tar.gz>
  (SHA256 `e746ecf6ed8e59ac04b3e6389e7fa3aef1177b12f54c55e38335ba3784a5323f`, as listed in `giac_2.0.0-14.dsc`
  beside it). That package is the source this project points to. The scripts for building the WebAssembly
  file itself aren't in it.
- **License.** GPL-3.0-or-later, as the `package.json` and `LICENSE` published with `giacwasm.js` state.

The Bessel and Airy functions of a complex argument, `src/engine/amos.ts`, are a TypeScript port of SciPy's C++
translation of D. E. Amos's Algorithm 644 (ACM TOMS 12, 1986, with its 1990 and 1995 remarks), from
[scipy/xsf](https://github.com/scipy/xsf) `include/xsf/cpu/amos/amos.h` at commit `3682d380`. That translation is
copyright the SciPy developers under the BSD 3-Clause license; Amos's routines were issued by Sandia Laboratories
and approved for unlimited release. Both notices are kept at the top of `amos.ts`, and, since the build drops
comments, the app serves them as `licenses/amos.txt`, linked from About.

`loess`, `src/engine/loess.ts`, is a TypeScript port of dloess, William S. Cleveland, Eric Grosse and Ming-Jen
Shyu's loess program from [netlib](https://www.netlib.org/a/dloess), copyright AT&T and used under its permission
notice, with the LINPACK and BLAS routines it calls. The notice is kept at the top of `loess.ts`, and the app
serves it as `licenses/loess.txt`, linked from About.

The text editor, `src/ui/richedit.ts`, is built on [ProseMirror](https://prosemirror.net/), by Marijn Haverbeke
and others, under the MIT license, with the small packages it uses (orderedmap, rope-sequence, w3c-keyname) under
the same. The build bundles them, so the app serves their notices as `licenses/prosemirror.txt`, linked from About.

Math is typed and drawn with [MathLive](https://mathlive.io/), by Arno Gourdol, under the MIT license. It comes
with the KaTeX fonts, copyright Design Science and Khan Academy, under the SIL Open Font License 1.1 with their
reserved font names. The build bundles both, so the app serves their notices as `licenses/mathlive.txt`, linked
from About.

Accented letters, Greek and Cyrillic in Paper-style text are drawn in CMU Serif (Computer Modern Unicode 0.7.0), by
Andrey V. Panov, under the SIL Open Font License 1.1, with the reserved font family name "Computer Modern Unicode
fonts". The four font files in `src/fonts/cmu` are as released, unchanged, with the package's `OFL.txt`; the app
serves the notice as `licenses/cmu.txt`, linked from About.

The Earth example carries NASA's Apollo 17 photograph "The Blue Marble", which is in the public domain; see
`examples/assets/README.md`.

## Hosting a copy

A build with `MATHMATH_SITE` set to a folder holding `site.json` adds a host's own parts without changing the
app: extra Content Security Policy sources, a script loaded after the app, and a link to the source code in
About. When the source is a GitHub repository, Share also points to its Discussions' Show and tell, for people
to post what they've made. The script can fill `#site-slot`, a bar at the left of the desk, clear of the paper and of Help on the right,
that otherwise stays hidden and never prints; it shows on wide screens and as a strip on phones.

```json
{
  "csp": { "script-src": ["https://widgets.example.com"], "frame-src": ["https://widgets.example.com"] },
  "script": "extras.js",
  "source": "https://github.com/example/MathMath",
  "home": "home.html",
  "links": [{ "text": "About", "href": "/about" }, { "text": "Privacy", "href": "/privacy" }],
  "examples": "/examples/"
}
```

- `home` names an HTML file in the folder: a paragraph or two of the site's own, shown in the splash. It may use
  only `p`, `h2`, `h3`, `ul`, `ol`, `li`, `a`, `strong`, `em`, `b`, `i`, `br` and `code`, with no attributes but
  an `href` on `a` to an `https://` address or a path on the site. Anything else stops the build.
- `links` is a row of up to eight links shown in the splash at every width, each `text` and an `href` of the same
  kinds.
- `examples` is where the splash's link to all the examples goes, as the site's own page of them, an `href` of the
  same kinds. Left out, it opens the app's gallery.

The build writes `dist/site/extras.js` and `dist/site/csp.txt`, the full policy for the host to send as a
`Content-Security-Policy` header. The page carries the same policy in a `<meta>` tag, and both apply. Without
`MATHMATH_SITE`, a build is exactly as before.

Every build writes the splash into `index.html`: what MathMath is, a worked example, the featured examples as
links (`featured: true` in `examples/sheets`), a link to them all, and the site's `home` and `links`, so the page
reads the same before any script runs. The app takes that markup over.

### Addresses

- `/?example=<slug>` opens that gallery example; the address keeps it while it's open. `/#example=<slug>` opens it
  too and is rewritten as `?example=`. A name the app doesn't know opens the app as usual; one newer than a copy
  kept for working offline comes from the server, and with no network the app says so.
- `/?examples` opens the gallery.
- `/?gist=<id>` opens a shared worksheet (Share explains how).

### Pages about the examples

`public/examples/index.json` lists each example's `slug`, `title`, `summary` and `description` (a paragraph or
two; paragraphs are separated by a blank line), and `featured: true` for the six on the splash. `sheetHtml(ws, { math })` in `src/render/sheet-html.ts` draws a
worksheet as static HTML in Node, with no page, worker or algebra engine: its text, its math with the answers
worked out, and X-Y, polar and Smith plots as SVG. `math` turns LaTeX into HTML, as MathLive's
`convertLatexToMarkup` from `mathlive/ssr` does. It returns `{ html, missing }`, where `missing` says what it left
out: exact answers, pictures, 3D, contour and vector field plots, and anything that reads a file. Read a
`.mathmath` file with `loadWorksheet` from `src/format/native.ts`. `SHEET_CSS` there is a starting stylesheet.

## Contributing

Questions, ideas and worksheets to show go in the repository's
[Discussions](https://github.com/brad-colbert/MathMath/discussions); a worksheet is shared there as a link to a
gist (Share on the toolbar explains how). See [CONTRIBUTING.md](CONTRIBUTING.md) for changes to MathMath itself. Commits are signed off under the Developer Certificate of Origin.
Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## License

Copyright (C) 2026 Pelican Labs, LLC.

Mathcad is a trademark of PTC Inc. MathMath is not affiliated with or endorsed by PTC.

GNU Affero General Public License v3.0 or later. See [LICENSE](LICENSE). Every source file carries the notice.
