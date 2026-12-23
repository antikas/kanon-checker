# Agent workflow guide

This synthetic example uses the included fixtures. Run commands from the package root after `npm ci`.

1. Run `node src/kanon.js static --config fixtures/static/defective.config.json --gate --out .kanon/example.json`. The command exits 1 because the fixture contains blocking findings.
2. Read `.kanon/example.json`. For a real project, inspect each file and line, then replace unintended literal values with the project's tokens. If a static value is intentional, record a narrowly scoped allow-list entry with a reason and review it.
3. Run `node src/kanon.js report --verdict .kanon/example.json --out .kanon/example.md` and read the report alongside the JSON. The example is a fixture, not an assessment of a real site.
4. Run `node src/kanon.js static --config fixtures/static/clean.config.json --gate`. This clean fixture exits 0. For a real project, rerun its own configuration after changes and investigate exit 2 as a tool error.
5. Build the real site, leave the build unchanged, and run `node src/kanon.js rendered --config <file> --gate`. Use a build you trust: its scripts run in the browser and can make requests. For an offline check, follow [trust and isolation](how-kanon-works.md#trust-and-isolation). Review warnings and axe incomplete results as well as blocking findings. Record the command, verdict paths and any checks that could not run.

The [rules reference](rules-reference.md) explains thresholds and evidence. The [README](../README.md) describes the full configuration and report format.
