# How Kanon works

```sh
node src/kanon.js static --config <file>
node src/kanon.js rendered --config <file>
node src/kanon.js report --verdict <file>
```

Run these from the package root after installing Node.js 22.12.0 or later and running `npm ci`.

Kanon checks a visual repository against its own design tokens. It does not design the interface or infer the intended design from a DESIGN.md file. You configure the source files, token stylesheets and, for rendered checks, the built pages.

`static --config <file>` scans source declarations. `rendered --config <file>` serves a build on loopback and measures each expected page at each configured width using an installed browser. Neither command downloads a browser. `report --verdict <file>` turns one or more saved verdicts into Markdown. The [README](../README.md) has configuration examples and complete command options.

Each scan writes a `kanon.verdict.v1` JSON file. Findings include a rule, severity, location, measured value, expected value and fix class. Rendered findings include page and viewport width. The run header records engine versions and counts. Reports read saved verdicts and derive their tables from their findings. They do not rerun checks.

Without `--gate`, a completed scan exits 0 even if it finds problems. With `--gate`, blocking findings cause exit 1. Warnings do not block. Invalid configuration, an empty scan, a directory that cannot be listed, a missing expected page and other tool failures exit 2. A report also exits 2, and writes nothing, for an invalid verdict: the run header and every finding, allowed finding, unused allow-list entry and axe incomplete entry are checked first. A completed run is evidence of what was measured, not proof that the whole interface is accessible.

Review each finding in context. Token checks can flag intentional values or limits of the scanner. Fix the source or token definition where appropriate. For an intentional static exception, an allow-list entry names the rule, file, line and reason; unmatched entries are reported. Inspect rendered evidence and axe incomplete results separately. See the [rules reference](rules-reference.md) and [agent workflow](agent-workflow-guide.md).

## Trust and isolation

Scans list regular files and omit linked entries, so a source file or page that exists only through a link is not checked. A path named in the config is followed even if it is a link. See [links](../README.md#links).

The rendered lane assumes a build that you trust and that stays unchanged while it is checked. The server listens on loopback and serves only regular files physically inside the build directory, so a link in the build cannot expose a file elsewhere. That check comes before the read, so it does not protect against a build that is being changed at the same time.

The installed browser is trusted too. Kanon starts whichever Chrome or Chromium it finds and records its version, but does not verify it. Playwright starts it with its default options, which turn the Chromium sandbox off, so a hostile page has fewer barriers than in everyday browsing.

The browser runs the scripts in the served pages. Those scripts, and the pages themselves, can make browser requests to any address the machine can reach. Kanon records failed requests but does not block any. It is not a sandbox for hostile input.

For an offline, self-contained check, run Kanon in a disposable environment with:

- loopback networking only;
- no private directories mounted;
- no credentials;
- the dependencies and the browser already installed.

A page that needs an outside resource then reports it as `network.failed`.
