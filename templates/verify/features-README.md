# Feature map

What to drive when verifying {{plumb:app}}. Each feature file names the user paths, stable handles, required state, commands, and observable proof. Implementation details stay out of it.

## Baseline preconditions

<!-- plumb:managed:start baseline -->
- Checks were written from intent and the recipes' `Expect:` lines before launch. The app was launched with `plumb verify --launch --expect <file>` (see `../SKILL.md`, Launch), and `.plumb/bin/doctor <run-id>` passes.
- Evidence goes to `.plumb/evidence/<run-id>/<feature-id>/`.
<!-- plumb:managed:end baseline -->

{{fill: The state every drive starts from: seeded data (which accounts and records exist), whether a session is signed in, and anything that must be reset between drives.}}

## Driving conventions

{{fill: Conventions shared by every feature: how to reach the app (base URLs come from the launch output), which handles to prefer in this app, and how to name evidence files.}}

## Proof and skip reporting

<!-- plumb:managed:start reporting -->
- Save `.http.json`, `.cli.json`, or `.aria.yml` artifacts as described in the skill. Every run needs evidence of both normal behavior and a negative control per feature; the CLI checks the locked assertions.
- A proof that drives one convenient entry point is incomplete when the feature lists others.
- A sub-feature you couldn't reach is `verified-unreachable` with the attempted route and the unmet prerequisite, never verified through a different path.
<!-- plumb:managed:end reporting -->

## Features

<!-- plumb:managed:start index -->
{{plumb:index}}
<!-- plumb:managed:end index -->
