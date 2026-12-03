---
name: plumb-pr
description: Verify a branch the way a pull request needs it: Plumb's impact set picks the deep-tier features the branch touches, you drive exactly those in the running app with the repo's verify skill, and Plumb writes the PR report. Use when the user runs /plumb-pr or asks to verify a branch or PR.
argument-hint: "[base, default main] [--differential]"
disable-model-invocation: true
allowed-tools: Bash(plumb *) Bash(.plumb/bin/doctor *) Bash(curl *) Bash(node *) Read Glob Grep Write Edit Agent
---

# Verify this branch for a pull request

Arguments: $ARGUMENTS. The base defaults to `main`; `--differential` opts into a second run at the merge base.

Run every shell command as its own Bash call, exactly as written: no `;`, `&&`, pipes, redirects, or `echo $?`. Sessions allow commands one by one (`plumb`, `node`, `curl`), so a chained command is refused even when each part alone would run. Create folders and files with the Write tool, and capture command output from a drive script, not with shell redirects. Never edit product code.

## 1. Plan

Run `plumb pr <base>`. It prints map freshness, impacted components, reasons and recipes for the features in scope, and uncovered entry points. Report uncovered entries; if `verify.uncovered.pr` is `"block"` (the default), request that they be mapped with `/plumb-refine` before calling the PR verified, even when no mapped feature needs a drive. If nothing needs verifying, say so and stop. If the map is stale, mention it in your report; don't fix it. For a differential run, obtain the full `mergeBase` from `plumb pr <base> --json`.

Verify exactly the listed features: no more, no fewer.

## 2. Head run

Read the verify skill and every planned recipe. The staged tree must match HEAD, and unstaged changes must not affect the drive. Stop and report any mismatch; don't change the user's index or working tree.

1. Before launch, write `.plumb/cache/expect.json` from PR intent (PR description, task, or commit message) and recipe `Expect:` lines, not the implementation. Include a normal drive and a negative control (`"control": true`) for each feature. Mark behavior the change adds with `"introduced": true`; keep this file unchanged for both runs.
2. Run `plumb verify --launch --expect .plumb/cache/expect.json` with any app-specific launch flags. Note the run id and tree. Run `.plumb/bin/doctor <head-run>`; don't drive if unhealthy.
3. Drive every planned sub-feature on this run's instance, saving the conventional artifacts. Doctor again after anything surprising. Write `report.md` and `report.json` with the launch tree, every locked sub-feature, and `logErrors` for errors actually caused by a locked control.
4. Clean up as the skill says, ending with `plumb verify --cleanup <head-run>`, even on failure. On a completed drive it must report the evidence intact.
5. Unless `verify.refute` is explicitly `false`, launch `plumb:evidence-refuter` with the Agent tool in fresh context, giving it only the head run directory. Save its JSON unchanged as `refute.json`. A `refuted` or `insufficient` verdict means address the cause and re-drive in a new run, never edit verdicts.

## 3. Differential base run (opt-in)

Only after the head run is cleaned up, launch `plumb verify --launch --ref <mergeBase> --expect .plumb/cache/expect.json` with the same app-specific flags. Do not run head and base concurrently. Doctor the base run, then drive the same sub-features against its own URLs or worktree, with equivalent starting state and inputs. Save the same relative artifact names and formats, including actual rejection or missing-surface evidence when the base behaves differently. Never skip a drive to manufacture a failed check. No base report or refuter verdict is needed. Always clean up with `plumb verify --cleanup <base-run>`; it removes the worktree but keeps the evidence. If the base can't boot or be driven, report the blocker, not a differential pass.

## 4. PR report

Run `plumb pr <base> --run <head-run>`, or `plumb pr <base> --run <head-run> --base-run <base-run>` for differential verification. Plumb checks the head proof and writes `pr-report.md` in the head run directory. In differential mode the same checks are evaluated against the base artifacts. If all checks for an `introduced` sub-feature already pass on base, the run doesn't prove the new behavior.

End with its verdict, the features and sub-features with their status, the report path, and anything the user must do (a failed feature with its evidence, a stale map).
