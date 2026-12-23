# Kanon

Kanon checks your website against the design rules you set. It shows you where a page breaks a rule and at which screen width, so you can go straight to the problem before you publish.

You run Kanon from the command line. It can inspect source files or open a local build in a browser. You choose the pages and checks. It writes the results to a file that you can read as a report or use to stop a build.

## Try a page with a small button

The included example site has a button smaller than its configured minimum of 44 pixels. A rendered check opens the page at each configured width and records a `target.min` finding for the button. The finding tells you which page and width to inspect.

The check measures the button's dimensions. It cannot tell you whether the button's label makes sense or whether the whole interaction is usable. Automated accessibility findings also need human review, including any results recorded as incomplete.

## How it checks a site

A static check scans configured source files for literal colours, pixel font sizes, named fonts and inline styles. It exempts the token stylesheets you name. Design tokens are the reusable values a site defines for choices such as colour and type.

A rendered check serves the built site on the local machine and opens each expected page in a browser. It checks accessibility with axe, along with layout, console errors and failed requests. When token stylesheets are configured, it also checks rendered colours, font sizes and fonts against their values.

A report turns saved verdicts into Markdown. It includes findings, their locations and counts. It does not rerun the checks. Review the findings and decide whether to change the site or its configuration. A static allow-list can record an intentional exception with a reason.

## What the results mean

The configuration declares the expected pages. A missing or unexpected page, an empty scan or an invalid configuration produces a tool error. Each finding records what was measured and what the rule expected. The test fixtures include pages with known findings and a clean page.

A completed check covers the configured files, pages and widths. It does not establish that a site is accessible in every use or that it matches the intended design. Kanon does not read design intent from a DESIGN.md file. Inspect the pages and test interactions with people and assistive technology as appropriate.

## Run it locally

Install Node.js 22.12.0 or later, clone this repository and run `npm ci` from its root. The rendered check needs installed Chrome or Playwright Chromium. Kanon does not download a browser.

Try the included static fixture from the repository root.

```sh
node src/kanon.js static --config fixtures/static/defective.config.json
node src/kanon.js report --verdict .kanon/verdict-static.json
```

Open `.kanon/report.md`. The fixture produces seven blocking findings, including `static.colour-literal` for `#c00` in `Badge.astro`. The scan completes with exit code 0 in report mode even when findings exist.

To try the built example site with installed Chrome, run the following. Its configuration lists the fixture pages and uses widths of 390 and 1440 pixels.

```sh
node src/kanon.js rendered --config fixtures/rendered/rendered.config.json
node src/kanon.js report --verdict .kanon/verdict-rendered.json
```

The report includes `target.min` for `small-button.html` at both widths and `axe.image-alt` for `image-alt.html`. To use installed Playwright Chromium, set `KANON_BROWSER=chromium` in the environment. The browser executes page scripts and can access addresses reachable from the machine. Read [trust and isolation](docs/how-kanon-works.md#trust-and-isolation) before checking a build.

For your own site, create a configuration file and run the commands below. Paths in the configuration are relative to that file. See [how Kanon works](docs/how-kanon-works.md), the [rules reference](docs/rules-reference.md) and the [agent workflow guide](docs/agent-workflow-guide.md) for details.

```sh
node src/kanon.js static --config <file> [--gate] [--out <file>]
node src/kanon.js rendered --config <file> [--gate] [--out <file>]
node src/kanon.js report --verdict <file> [--verdict <file> ...] [--out <file>]
```

A completed run exits 0. With `--gate`, blocking findings cause exit 1. Tool errors exit 2. The default verdict paths are `.kanon/verdict-static.json` and `.kanon/verdict-rendered.json`. The default report path is `.kanon/report.md`.

## Static lane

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

Globs and token stylesheets are relative to `root`. An allow-list has the form `{"entries": [{"rule": "static.colour-literal", "file": "src/site.css", "line": 4, "reason": "Approved exception"}]}`. Unmatched entries appear in the verdict. Supported source extensions are `.css`, `.scss`, `.astro`, `.html`, `.tsx`, `.jsx`, `.js`, `.ts`, `.mjs` and `.cjs`.

## Rendered lane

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

The page list must match the HTML files found in the build, including `404.html`. If source globs are configured, Kanon checks whether the build is older than the matched source files. Token stylesheets are relative to `sourceRoot`. With no token stylesheets, token and font checks do not run. The default minimum target size is 24 pixels and the default headline limit is two lines.

## Links

Scans omit symbolic links and Windows junctions found during directory listing. A path named in the configuration is followed if it is a link. The local server follows a link only when its target is physically inside the build directory. The build must remain unchanged during the check. See [trust and isolation](docs/how-kanon-works.md#trust-and-isolation) for the limits of this boundary.

## Tests and reference

Run `npm test` for the fast tests and `npm run test:deep` for the browser tests. The tests need Git on the `PATH`. On Windows, the package and temporary directory must be on local NTFS drives for junction tests. Set `KANON_BROWSER=chromium` for the deep tests when Chrome is unavailable.

The [rules reference](docs/rules-reference.md) lists the checks and their severities. The [workflow guide](docs/agent-workflow-guide.md) covers using verdicts during development. The fixture font has a separate [licence](fixtures/rendered/site/assets/fonts/LICENSE-fixture-serif.txt).

The command entry point is `src/kanon.js`. Configuration and verdict handling live in `src/config.js` and `src/verdict.js`. The `src/static`, `src/rendered` and `src/report` directories contain their respective checks and reporting logic. External tools are connected through `src/adapters`.
