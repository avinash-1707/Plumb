---
name: verify-{{plumb:slug}}
description: "Drive {{plumb:app}} ({{plumb:surface}}) the way a user does and capture evidence. Use to verify changes, reproduce bugs, or prove a feature works before commit or PR."
---

# Verify {{plumb:app}}

Drive the real app on the real user path and keep the proof. Follow Launch, Doctor, Drive, Evidence, and Cleanup, then obtain the independent review below. The feature map in `features/` says what to drive; `features/README.md` is its index.

Run every shell command as its own Bash call, exactly as written: no `;`, `&&`, pipes, redirects, or `echo $?`. Sessions allow commands one by one (`plumb`, `node`, `curl`), so a chained command is refused even when each part alone would run. Create folders and files with the Write tool, and capture command output from a drive script, not with shell redirects.

## Launch

<!-- plumb:managed:start launch -->
{{plumb:launch}}
<!-- plumb:managed:end launch -->

{{fill: The exact launch command for this app, as a fenced sh block: `plumb verify --launch --expect .plumb/cache/expect.json` plus one `--env 'NAME=value'` per variable that must follow another run target's port or the run id (use {port:<target>} and {runId}). Then any data isolation this run needs (a disposable database name via {runId}, a temp data dir), or one sentence saying why isolation is impossible here and that you must never drive an instance this run didn't start.}}

## Doctor

<!-- plumb:managed:start doctor -->
Run Doctor before the first drive, after any failed drive, and whenever anything looks off:

```sh
.plumb/bin/doctor <run-id>
```

It is read-only. It checks that every run target's process group is alive, that its port is held by this run and not by something else, that its readiness probe passes, and that every service answers, then runs the app-specific checks below. Exit 0 means the instance is worth driving. Anything else: read its output, then relaunch rather than drive a broken instance.
<!-- plumb:managed:end doctor -->

{{fill: The app-specific checks .plumb/bin/doctor runs after Plumb's (expected build or version, auth working, seeded data present), one bullet each with the exact command and what a pass looks like. These checks must also be appended to .plumb/bin/doctor below its managed block.}}

## Drive

{{plumb:drive}}

## Evidence

<!-- plumb:managed:start evidence -->
Before launching, write `.plumb/cache/expect.json` from the change's intent (task, commit message, PR, or issue) and the recipes' `Expect:` lines. Use the recipe as intent for routine verification. Never infer expected results from how the change is implemented or from a trial response. Example:

```json
{
  "schemaVersion": 1,
  "intent": "Users can fetch an existing order and get a not-found response for a missing one.",
  "intentSource": "task",
  "features": [
    {
      "id": "orders",
      "subFeatures": [
        {
          "id": "fetch",
          "checks": [{ "kind": "json", "artifact": "orders/fetch.http.json", "path": "response.body.id", "equals": "order-123" }]
        },
        {
          "id": "missing-order",
          "control": true,
          "checks": [{ "kind": "json", "artifact": "orders/missing.http.json", "path": "response.status", "equals": 404 }]
        }
      ]
    }
  ]
}
```

Each check uses one assertion: JSON uses a dot path (numeric segments index arrays, `""` means the whole document) and `equals`, `contains`, `exists: true`, or `absent: true`. Text uses `contains`, `notContains`, or `matches` (a JavaScript regex source without flags). Artifact paths are relative to the run directory under the feature id. Missing or unreadable artifacts fail their checks. Launch locks the expectation file by hash; never change its locked copy.

Write everything for a run under `.plumb/evidence/<run-id>/<feature-id>/`, where `<run-id>` is the id `plumb verify --launch` printed.

- UI proof: `<name>.aria.yml` (ARIA snapshot text), `<name>.png` (screenshot with the app's identity visible), and `console.log` (console errors seen during the drive).
- API proof: `<name>.http.json` with `request: { method, url, body? }` and `response: { status, headers, body }`. Parse JSON bodies and keep other bodies as text.
- CLI proof: `<name>.cli.json` with `command` (argument array), `exitCode`, `stdout`, and `stderr`.
- Mutation proof: a second, read-only view of the stored value (re-fetch, re-open, or a database read).

When the drive is done, write two files in the run directory:

- `report.md`: what was driven, through which entry point, what was observed, and each artifact path.
- `report.json`, which Plumb checks before it accepts the run:

```json
{
  "schemaVersion": 1,
  "runId": "<run-id>",
  "tree": "<the tree plumb verify --launch printed>",
  "features": [
    {
      "id": "<feature-id>",
      "subFeatures": [
        {
          "id": "<sub-feature-id>",
          "status": "verified",
          "entryPoint": "<the user entry point you drove>",
          "artifacts": ["<feature-id>/<file>"],
          "observed": "<what the evidence shows>"
        }
      ]
    }
  ],
  "logErrors": []
}
```

`status` is `verified` (driven on the real user path, with artifacts), `failed` (driven, and the behavior was wrong), or `verified-unreachable` (could not be reached: add `"prerequisite"` naming what was missing). A sub-feature you skipped is never reported as verified through a different path.

Inspect the target and service logs listed in `run.json`. The CLI scans them for uncaught errors, HTTP 5xx access lines, and other configured patterns. In `report.json`, add a `logErrors` entry only for an error actually caused by a locked negative control: `{ "at": "logs/<file>.log:<line>", "subFeature": "<feature-id>/<control-id>", "reason": "<why the control caused it>" }`. Leave unexpected errors unexplained; they block proof.

After cleanup, unless `.plumb/config.json` explicitly sets `verify.refute` to `false`, use the Agent tool to launch `plumb:evidence-refuter` in fresh context with the run directory. Save the agent's JSON unchanged as `<run-dir>/refute.json` before stamp, PR acceptance, or sync. Treat `refuted` and `insufficient` as failures to prove the claim: address the reason and re-drive in a new run. Never edit verdicts.
<!-- plumb:managed:end evidence -->

## Cleanup

<!-- plumb:managed:start cleanup -->
Always clean up, after a failed drive too. First remove any scratch state the run created (listed below), then tear down what the launch started:

```sh
plumb verify --cleanup <run-id>
```

It stops exactly the process groups and services the launch recorded, never anything by process name, and then confirms that every artifact listed in `report.json` still exists. Evidence is never removed. Exit 1 means something survived teardown or the evidence is gone: report it, don't hide it.
<!-- plumb:managed:end cleanup -->

{{fill: Scratch state this app's drives create and the exact command that removes each (temp databases, data dirs, fixtures, verification scaffolding), or "None: drives only create evidence." when there is none.}}

## Helpers

<!-- plumb:managed:start helpers -->
- `.plumb/bin/doctor <run-id>`: the Doctor check above. Executable; app-specific checks go below its managed block.
- `plumb verify --launch --expect <file>`, `--doctor <run-id>`, `--cleanup <run-id>`: lock checks and start, check, and tear down a run (Plumb's CLI).
- `plumb verify --plan`: which features the staged changes touch, why, their recipe files, and any uncovered entry points.
<!-- plumb:managed:end helpers -->

## Proof standards

<!-- plumb:managed:start proof-standards -->
- Exercise the real user path, not internal setters or test-only endpoints.
- Capture the action and the resulting state, not just the final screen.
- Verify side effects (rows written, files created, messages sent) alongside what is visible.
- Use mocks only where a production boundary already isolates the external system.
- Don't trust dry-run or test-mode flags. Observe what they actually skip (files, network, git refs).
- An unreachable entry point is reported as `verified-unreachable` with the attempted route and the unmet prerequisite.
- Never drive an instance that hasn't passed Doctor since it last did something surprising.
- Every feature needs a successful normal drive and a negative control on the same user path in every run. Use an input the app must reject, a missing record, or a value that can't occur. Check for the specific rejection or absence, not just that the happy-path result is missing. Record an observed, correct rejection as its own `verified` sub-feature; `failed` is only for wrong app behavior.
- Never weaken a check to make it pass: don't drop a step, loosen what you look for, or switch to an easier entry point after a failure. Either the recipe is wrong (fix it, then prove the fixed recipe on the same path) or the app is (report it as `failed`).
<!-- plumb:managed:end proof-standards -->
