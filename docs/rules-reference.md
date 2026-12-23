# Rules reference

The [static checks section](#static-lane) specifies configuration, exclusions, result granularity and tool errors. Static rules are blocking: `static.colour-literal` detects literal CSS colours, `static.px-font-size` detects pixel font sizes, `static.font-family-literal` detects named families, and `static.inline-style` detects inline styles. Token stylesheets are exempt from the static scan. A reasoned allow-list entry can allow a specific finding.

Rendered checks run on each configured page and width. The defaults are 390 and 1440 pixels wide and 900 pixels high. Axe WCAG and target-size violations block; best-practice violations warn. Incomplete axe results are recorded but not counted. Console errors and failed requests block. `layout.overflow` checks document width; `layout.clipped` checks text clipped by a hidden or clipped box. `target.min` blocks interactive elements smaller than `targetMin`, default 24 pixels, with an exception for inline links in running text. `headline.lines` warns when an h1 or h2 exceeds `headlineMaxLines`, default 2.

With configured token stylesheets, `token.colour`, `token.font-size` and `token.font-family` block computed values outside the token sets. Font size comparison has a 0.05 pixel tolerance. `font.fallback` and `font.load-failed` block failed use or loading of token web fonts. Visually hidden text is excluded from token, font and clipped-text checks. See the [rendered rules](#rendered-lane) for the measurement definitions and exceptions.

Findings carry measured and expected evidence and a fix class. Inspect the page and configuration before changing a value: a deliberate exception or an inaccurate measurement needs investigation. A warning is still worth reviewing. Never treat a tool error or an empty scan as a clean result.

The commands below use `kanon` for `node src/kanon.js`. Run them from the project folder.

## Static lane

`kanon static --config kanon.config.json [--gate] [--out <file>]` writes the verdict to `--out` (default `.kanon/verdict-static.json`). Report mode exits 0 after a completed run; `--gate` exits 1 when blocking findings remain.

```json
{
  "static": {
    "root": ".",
    "sourceGlobs": ["src/**/*.{astro,tsx,css}"],
    "tokenStylesheets": ["src/styles/tokens.css"],
    "allowList": "kanon.allow.json"
  }
}
```

Paths in the config are relative to the config file; globs (`*`, `**`, `?`, `{a,b}`) and token stylesheets are relative to `root`. Supported files: `.css`, `.scss`, `.astro`, `.html`, `.tsx`, `.jsx`, `.js`, `.ts`, `.mjs`, `.cjs`; any other matched file is a tool error. `node_modules` and `.git` are never scanned.

Rules, all blocking, one finding per rule, file and line:

| Rule | Finds |
|---|---|
| `static.colour-literal` | hex, `rgb()`, `rgba()`, `hsl()`, `hsla()` or `oklch()` in a declaration value |
| `static.px-font-size` | a raw `px` value (or a unitless JSX number) in `font-size` or the `font` shorthand |
| `static.font-family-literal` | a font name in `font-family`, the `font` shorthand or a `var()` fallback; generic and global keywords are not names |
| `static.inline-style` | a `style` attribute in markup or JSX |

Declarations are CSS rule bodies (stylesheets and `<style>` blocks), `style` attribute values, and JSX `style={{…}}` object properties. Comments, prose, copy strings, frontmatter, scripts and regular expressions are not declarations. Declared token stylesheets are exempt as whole files.

Allow-list (`static.allowList`): `{ "entries": [{ "rule", "file", "line", "reason" }] }`. Every entry needs a reason. A matched finding moves to `allowed` with its reason; entries that match nothing are listed in `unusedAllowEntries`.

Tool errors (exit 2): unreadable or invalid config or allow-list, no file matched, only exempt files matched, a missing declared token stylesheet, an unsupported file type, any directory under `root` that cannot be listed (`node_modules` and `.git` are never listed).

Set `KANON_FIXED_CLOCK=<ISO time>` to fix the clock; two runs over the same tree then give byte-identical JSON.

## Rendered lane

`kanon rendered --config kanon.config.json [--gate] [--out <file>]` writes the verdict to `--out` (default `.kanon/verdict-rendered.json`).

```json
{
  "rendered": {
    "buildDir": "dist",
    "expectedPages": ["index.html", "about/index.html", "404.html"],
    "widths": [390, 1440],
    "colorScheme": "light",
    "browser": "chrome",
    "sourceRoot": ".",
    "sourceGlobs": ["src/**/*.{astro,css}"],
    "tokenStylesheets": ["src/styles/tokens.css"],
    "targetMin": 44,
    "headlineMaxLines": 2
  }
}
```

The build directory is served read-only on a loopback port. Every `.html` file below it, `404.html` included, is a page; the discovered set must equal `expectedPages` (posix paths relative to `buildDir`). Each page is opened in a fresh browser context at every width (default 390 and 1440, viewport height 900) in the configured colour scheme (default `light`).

The server answers `GET` and `HEAD` for regular files that are physically inside the build directory. A link that leads outside it, a malformed path and a missing file all answer 404. Page discovery starts from regular files and omits linked entries, as described in [links](../README.md#links). This boundary assumes a build and a browser you trust, and a build that does not change during the run; see [trust and isolation](how-kanon-works.md#trust-and-isolation) before checking anything else.

Browser: `rendered.browser` is `chrome` (the installed Chrome channel, the default) or `chromium` (Playwright's installed Chromium); `KANON_BROWSER` overrides it. No browser is ever downloaded.

Rules:

| Rule | Severity | Finds | Granularity |
|---|---|---|---|
| `axe.<rule-id>` | blocking for rules tagged `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, and `target-size`; warning for `best-practice` | an axe violation; `measured` is the node count | one per rule, page and width |
| `console.error` | blocking | a console error or uncaught exception; resource-load errors are left to `network.failed` | one per message, page and width |
| `network.failed` | blocking | a request that failed or answered with HTTP status 400 or above | one per request, page and width |
| `layout.overflow` | blocking | document `scrollWidth` above `clientWidth` (WCAG 1.4.10); `measured` lists the outermost elements past the viewport with no scrolling or clipping ancestor | one per page and width |
| `layout.clipped` | blocking | text reaching past the padding box of an `overflow: hidden` or `clip` box | one per box, page and width |
| `target.min` | blocking | an interactive element narrower or shorter than `targetMin` (default 24); inline links in running text are exempt | one per element, page and width |
| `headline.lines` | warning | an h1 or h2 over `headlineMaxLines` line boxes (default 2, a kanon default) | one per element, page and width |
| `token.colour` | blocking | a text colour or effective background colour (the first opaque self-or-ancestor background, else the canvas colour) that equals no token | one per element, page and width |
| `token.font-size` | blocking | a font size within 0.05px of no token size | one per element, page and width |
| `token.font-family` | blocking | a computed font stack that equals no token stack | one per element, page and width |
| `font.fallback` | blocking | text not rendered by the loaded web font of a token family: a platform font reported by `CSS.getPlatformFontsForNode` without `isCustomFont`, or no loaded `FontFace` for the element's first family | one per element, page and width |
| `font.load-failed` | blocking | a token family's `FontFace` with `status` `error`; an unrequested (`unloaded`) face is not a failure | one per family, page and width |

axe receives one options object holding both the tag filter (`runOnly`) and the rule switches (`rules`): `target-size`, plus every rule axe ships as `deprecated` that carries a selected tag (axe skips deprecated rules under a tag filter; experimental rules stay off). The options used are recorded in the verdict as `axeOptions`. axe `incomplete` results are listed in `incomplete` and never counted.

Tool errors (exit 2): unreadable or invalid config (including `targetMin`, `headlineMaxLines` and `tokenStylesheets`), an unreadable token stylesheet or token stylesheets with no custom properties, a missing build directory, a directory under `buildDir` or a used `sourceRoot` that cannot be listed, zero pages, a page set that differs from `expectedPages`, an unknown browser value, a browser that will not launch, a page that cannot be opened, and a stale build (the newest file in `buildDir` is older than the newest file matched by `sourceGlobs` under `sourceRoot`; skipped when no `sourceGlobs` are declared).

Tokens: every custom property declared in `tokenStylesheets` (paths relative to `sourceRoot`) is a token. `var()` references are substituted from the first declaration of each name, then the browser resolves each value at every width as a colour, a font size and a font family; a value the browser rejects for a property is not a token of that kind, and a value valid as a colour or size is not a font family. `rem` under the page's root size and `clamp()` with `vw` terms therefore compare as rendered. Token families are the first non-generic family of each token stack; one is a web font when the page declares a `FontFace` for it, and `font.fallback` only applies when at least one is. With no `tokenStylesheets` the token and font rules do not apply.

Text elements are elements with their own non-blank text that render. Visually hidden text (a clip rect, a `clip-path` inset, or a box of 1px or less with clipped overflow, on the element or an ancestor) is excluded from the token, font and `layout.clipped` rules.

The fixture site in `fixtures/rendered/` gives, at each width: `clean.html` 0; `image-alt.html` `axe.image-alt` 1; `console.html` `console.error` 1; `missing-image.html` `network.failed` 1; `best-practice.html` `axe.landmark-complementary-is-top-level` 1 warning. axe 4.14 lets an `aside` sit directly in `main`, so the fixture's aside sits in a named `section` inside `main`. Its font is served under the family name `Fixture Serif`; see [fixture font](#fixture-font). Its root is 112.5% and its h1 token is a `clamp()` with a `vw` term.

The remaining fixture pages (`targetMin` 44) give: `overflow.html` `layout.overflow` 1 at 390 only; `scroll-table.html` 0; `clipped.html` `layout.clipped` 1; `small-button.html` `target.min` 1; `target-size.html` `axe.target-size` 1 and `target.min` 2; `long-headline.html` `headline.lines` 1 warning at 390 only; `off-token-colour.html` `token.colour` 1; `off-token-size.html` `token.font-size` 1; `arial.html` `token.font-family` 1 and `font.fallback` 1; `font-missing.html` (token stylesheet variant `tokens-missing-font.css`, whose face has only an absent `local()` source) `font.load-failed` 1 and `font.fallback` 2; `sr-only.html` 0. In all: 16 blocking and 2 warnings at 390, 15 blocking and 1 warning at 1440.

## Report

`kanon report --verdict <file> [--verdict <file> ...] [--out <file>]` renders one or more `kanon.verdict.v1` files as one markdown report, written to `--out` (default `.kanon/report.md`). It reads the verdict JSON only. For each verdict, in the order of the `--verdict` flags, it gives:

- the run header: lane, mode, kanon version, engines, base commit, generated time and counts;
- a summary line: blocking, warning and allowed totals;
- a count table: one row per rule and severity with the number of findings and of distinct locations (a file, or a page and width), and a total row;
- per rule, a table of its findings: location, measured, expected and fix class;
- the allowed findings with their reasons, the unused allow-list entries and the axe `incomplete` list, each only when present.

A final `Totals` section gives the summary and count table over all verdicts. Every count is computed from the findings arrays, so the tables equal the JSON. Table cells escape `|`, backticks and markdown punctuation, and turn line breaks into `<br>`, so every row keeps the header's column count. The output uses LF line endings and reads no clock: the same input gives byte-identical output.

Tool errors (exit 2): no `--verdict`, an unreadable file, invalid JSON, a `schema` other than `kanon.verdict.v1`, a verdict without a findings array, a lane other than `static` or `rendered`, and any part of the report's input that breaks the [verdict contract](#verdict-kanonverdictv1). The message names the file and the field. No report is written on a tool error, and an existing report is left as it was. `fixtures/report/rendered.verdict.json` is a committed verdict of the rendered fixture site, read by the fast-lane report tests.

## Verdict `kanon.verdict.v1`

`{ schema, run, summary, findings, allowed, … }`. `run` holds `lane`, `mode`, `kanonVersion`, `engines`, `baseCommit`, `generatedAt` and `counts` (`filesScanned`, `pagesVisited`, plus lane counts). Each finding holds `ruleId`, `severity` (`blocking` or `warning`), `file` and `line` or `page` and `width`, `measured`, `expected` and `fixClass`. Findings are sorted by location, then rule.

`kanon report` checks these parts before it writes anything:

- `mode` is `report` or `gate`; `kanonVersion` is non-blank text; `generatedAt` is an ISO-8601 UTC time.
- `engines` maps each engine name to non-blank version text and may be empty. `baseCommit` is text, or `null` outside a Git repository.
- `counts` are non-negative integers: `filesScanned` and `pagesVisited`, with `filesMatched` and `filesExempt` for `static`, or `widths` and `pageLoads` for `rendered`.
- `findings` and `allowed` entries follow the finding shape, located by `file` and `line` for `static` or `page` and `width` for `rendered`. An allowed entry also has a non-blank `reason`.
- `unusedAllowEntries` (static lane) entries have `rule`, `file` and `line`. `incomplete` (rendered lane) entries have `ruleId`, `page`, `width` and `nodes`, a count.

`allowed`, `unusedAllowEntries` and `incomplete` may be absent or empty.

## Fixture font

`fixtures/rendered/site/assets/fonts/fixture-serif.ttf` is the unmodified DejaVu Serif 2.37 binary from the Debian package `fonts-dejavu-core` 2.37-8. Its SHA256 is `8f2c103bfa3fd5de71f1b92b18f21906b5a26871fb7e19a9a4c9af539c3cc7ab`. It has its own licence notice, [LICENSE-fixture-serif.txt](../fixtures/rendered/site/assets/fonts/LICENSE-fixture-serif.txt), separate from the licence of the code.
