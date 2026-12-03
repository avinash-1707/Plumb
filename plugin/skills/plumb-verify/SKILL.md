---
name: plumb-verify
description: Deep-verify staged changes, or named features, by driving the running app with the repo's verify skill and capturing evidence; writes Plumb's deep stamp on a pass. Use when the user runs /plumb-verify, or when Plumb's commit hook blocks a git commit and says to run /plumb-verify.
argument-hint: "[feature-id ...]"
allowed-tools: Bash(plumb *) Bash(.plumb/bin/doctor *) Bash(curl *) Bash(node *) Read Glob Grep Write Edit Agent
---

# Verify changes in the running app

Features to verify: $ARGUMENTS (when empty, the staged changes decide).

Run every shell command as its own Bash call, exactly as written: no `;`, `&&`, pipes, redirects, or `echo $?`. Sessions allow commands one by one (`plumb`, `node`, `curl`), so a chained command is refused even when each part alone would run. Create folders and files with the Write tool, and capture command output from a drive script, not with shell redirects.

## 1. Plan

Run `plumb verify --plan --staged`. It prints the verify skill's path, touched features with reasons and recipes, and uncovered entry points. Report uncovered entries; in `verify.uncovered.commit: "block"` mode, stop and use `/plumb-refine` to map them before stamping. If features were named above, verify those (each must exist in `.plumb/features.json`); include all staged deep features if stamping for a commit. If nothing needs a drive, say so and stop.

Read the verify skill (`SKILL.md`) and each recipe file before you start.

## 2. Lock expectations at launch

Before launch, write `.plumb/cache/expect.json` using the Evidence format, the task or commit message, and the recipes' `Expect:` lines (use the recipe if no change intent is available). For an older recipe without `Expect:` lines, use its documented observable outcomes and suggest `/plumb-refine`; if no honest check can be written, report the blocker. Never take expected values from the diff's implementation or a drive result. Choose concrete assertions for each planned sub-feature, including a normal drive and a negative control (`"control": true`) per feature.

Run `plumb verify --launch --expect .plumb/cache/expect.json`, preserving any app-specific `--env` flags from the recipe. The working copy you drive must match the staged code; don't drive with relevant unstaged changes. Note the run id, tree, and URLs. Then run `.plumb/bin/doctor <run-id>`. If launch or Doctor fails, don't drive; clean up any launched run and report the failure.

## 3. Drive and capture evidence

For each feature, drive every sub-feature reachable from the changed code, following its recipe and the skill's Drive section, on this run's URLs only. Save evidence under `.plumb/evidence/<run-id>/<feature-id>/` as the skill's Evidence section says.

- After any failed or surprising drive, run Doctor again before the next one. If Doctor can't see the problem (a wedged page on a healthy process), clean up and launch a new run with the same expectations.
- A sub-feature you can't reach is `verified-unreachable` with the attempted entry point and the missing prerequisite. Never mark it verified through a different path.
- Never edit product code to make a drive pass. A wrong behavior is a `failed` sub-feature with its evidence.

## 4. Report

Write `report.md` and `report.json` in the run directory as the Evidence section shows. Use the tree `--launch` printed. Report every locked sub-feature; a correct control rejection is `verified`. Inspect the run's target and service logs and include `logErrors` only for matches actually caused by a locked control.

## 5. Cleanup

Do the skill's Cleanup steps, ending with `plumb verify --cleanup <run-id>`. Always, also after a failure. It must report the evidence intact; if it doesn't, the run proves nothing.

## 6. Independent review and stamp

Unless `verify.refute` is explicitly `false`, launch `plumb:evidence-refuter` with the Agent tool in a fresh context, giving it only the run directory. Save its JSON unchanged as `refute.json` there. For `refuted` or `insufficient`, address the cause and re-drive in a new run; never edit verdicts.

Run `plumb verify --stamp <run-id>`. On success the commit gate accepts this exact staged content. If it refuses, its issues say why (a feature not verified, a failed sub-feature, staged changes that moved since launch); fix the cause and verify again, or report it.

End with: features driven, each sub-feature's status, the evidence directory, and the stamp (or why there is none).
