# {{plumb:title}}

{{fill: One paragraph describing what the user sees and can do, in user terms.}}

## Sub-features

{{fill: One bullet per sub-feature: a short kebab-case id in backticks and one line, e.g. - `create-save` persists a title and body.}}

## How to get to it (user POV)

{{plumb:entry-points}}

{{fill: Every user entry point to this feature (buttons, links, keyboard shortcuts, routes, CLI commands, endpoints), one bullet each, in user terms. Keep or reword the entry points the map found above; add the ones it can't see.}}

## Driving it with {{fill: harness name, e.g. Playwright or curl}}

Preconditions: {{fill: the state this feature needs beyond the baseline (signed in as which seeded user, which records exist).}}

{{fill: Labeled bullets, one per sub-feature: give the user action and the exact command or script step with real selectors or URLs, including a separate read-back for any write. End each bullet with its own indented Expect: line naming the artifact and assertion, e.g. `Expect: orders/read-back.http.json has response.body.title equal to the submitted title.` Include a negative control on the same user path and its own Expect: line for the rejection.}}

## Gotchas

{{fill: Traps that waste or invalidate a run (caches, eventual consistency, flaky waits, shared state between drives), or "None known yet."}}
