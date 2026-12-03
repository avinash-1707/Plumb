---
name: plumb-refine
description: Keep the repo's verify skill and feature map honest as the app changes. Reads every feature against the source in parallel, drives every feature live, triages drift, and ends with exactly one outcome - clean, changed, or blocked. Use when the user runs /plumb-refine, after verification missed a bug, or on a schedule.
disable-model-invocation: true
allowed-tools: Bash(plumb *) Bash(.plumb/bin/doctor *) Bash(curl *) Bash(node *) Read Glob Grep Write Edit Agent
---

# Refine the verify skill

You keep `.claude/skills/verify-<slug>/` and `.plumb/features.json` true to the app. You may change only the verify skill (through its draft), `.plumb/features.json`, and `.plumb/bin/doctor` below its managed block. Never product code. Never edit inside a `plumb:managed` block.

Run every shell command as its own Bash call, exactly as written: no `;`, `&&`, pipes, redirects, or `echo $?`. Sessions allow commands one by one (`plumb`, `node`, `curl`), so a chained command is refused even when each part alone would run. Create folders and files with the Write tool, and capture command output from a drive script, not with shell redirects.

The run ends with exactly one outcome, stated explicitly:

- **clean**: every feature got source and live coverage; nothing to change.
- **changed**: one set of proven corrections to the skill, feature map, features.json, or doctor helper.
- **blocked**: coverage couldn't finish or a fix couldn't be proven; say exactly what blocked it.

Write run notes (features covered, unreachable prerequisites, drift found, outcome) to `.plumb/evidence/refine-<timestamp>/notes.md`. They are not committed.

## 0. Locate the skill

Run `plumb status`. If no skill is published, stop: the user needs `/plumb-init`. Read the skill, `features/README.md`, every feature file, and `.plumb/features.json`.

## 1. Index hygiene

Run `plumb verify --validate`. Missing, extra, duplicate, or dead entries (a feature file without a features.json entry or the reverse, an entry point or path the map no longer has, a README index line for a missing file) are doc drift to fix in step 5.

## 2. Source wave

Run `plumb verify --stale`. It lists each feature as `fresh` (its code is unchanged since a live run last confirmed it), `stale` (with the changed files), `unaudited` (never confirmed), or `unknown` (its sync commit isn't in this clone). Read the stale, unaudited, and unknown features from source; skip the fresh ones unless the user asked for a full pass or the churn sweep in step 3 points at one.

Launch one `plumb:feature-source-reader` agent per feature file to read, all in a single message so they run in parallel. Each prompt names the feature file path and pastes its `.plumb/features.json` entry. They read only; they never drive the app or edit files.

## 3. Reconcile

- Every feature has a returned summary; relaunch any that failed, once.
- Merge the live recipes so the live pass needs as few app states (sign-ins, seeded records) as practical. Flag missing `Expect:` lines for the draft. Confirm observed outcomes against intent and the existing recipe rather than accepting changed behavior merely because source now implements it.
- Spot-check each cited drift claim by opening the cited line yourself. Drop claims that don't hold.
- Sweep recent churn for user-facing surfaces missing from the map: run `plumb map --update`, then `plumb map show <component>` for components whose entry points changed. Call a surface missing only with a concrete source path.

## 4. Live pass

Required even when the source looks clean. You own all driving.

1. Before launch, write `.plumb/cache/expect.json` as the skill's Evidence section shows. Use intended user behavior and the recipe `Expect:` lines, not current implementation behavior. Include a normal sub-feature and a negative control (`"control": true`) per feature.
2. Run `plumb verify --launch --expect .plumb/cache/expect.json` with the skill's app-specific flags. Doctor before driving and after any failed drive. If Doctor identifies a stale recipe, fix the draft (step 5) and retry once before calling it blocked.
3. Drive every feature, save the conventional artifacts, and write `report.md` and `report.json` with the launch tree and all locked sub-features. Include `logErrors` only for errors actually caused by a locked control.
4. Always run `plumb verify --cleanup <run-id>`, including after failures. On a completed drive it must report the evidence intact.
5. Unless `verify.refute` is explicitly `false`, launch `plumb:evidence-refuter` with the Agent tool in fresh context, giving it only the run directory. Save its JSON unchanged as `refute.json`. Refuted or insufficient evidence requires a new drive after fixing its cause, never editing verdicts.

## 5. Triage and fix

For each finding:

- **Doc drift** (the skill or a feature file is wrong about working code): fix it.
- **Harness gap** (working behavior the recipe can't drive): fix the recipe and its `Expect:` lines, then repeat the live proof flow in a new run for the affected feature, including a locked control on the same path. Record the control as a `verified` sub-feature whose `observed` names what was rejected; `failed` is only for wrong app behavior.
- Never weaken a check to make a feature pass: don't drop a step, loosen what the recipe looks for, or switch to an easier entry point. If the honest recipe fails, it is a product gap.
- **Product gap** (the app is broken): report it with its evidence. Keep it out of the change.

To change the skill, run `plumb verify --edit`: it copies the published skill to `.plumb/cache/draft/verify-<slug>/`. Edit only there (Claude Code asks before every write under `.claude/`), plus `.plumb/features.json` and the doctor helper. Then run `plumb verify --validate` until it passes and `plumb verify --publish`.

## 6. Ship or stop

Before declaring **clean** or **changed**, run `plumb verify --sync <run-id>` for the completed proof runs (live pass and any successful re-drive, oldest first). Check which features were actually synced; if a feature is skipped and not covered by a passing re-drive, the outcome is **blocked**. Sync changes only `syncedAt` values in `.plumb/features.json`; commit those with the rest.

- **changed**: re-read every file you changed, then present the change set: each fix with the drift it corrects (`path:line` in the code) and the live evidence that proves it.
- **clean** or **blocked**: report the outcome and the coverage honestly: which features got source and live coverage, and what blocked the rest.
