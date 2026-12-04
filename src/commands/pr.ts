import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, type Config } from "../config.ts";
import { CouldNotCompleteError, UsageError } from "../errors.ts";
import { ExitCode } from "../exit-codes.ts";
import { FEATURES_PATH, loadFeatures, type FeatureIndex } from "../features.ts";
import { headTree } from "../git.ts";
import { branchChanges } from "../impact/changes.ts";
import { computeImpact, type Impact } from "../impact/impact.ts";
import type { Io } from "../io.ts";
import { buildMap, isIgnored } from "../map/build.ts";
import { staleMapFiles } from "../map/freshness.ts";
import { loadValidProfile } from "../profile/load.ts";
import { validate } from "../schema/validate.ts";
import { type Check, evaluateCheck, loadExpect } from "../verify/expect.ts";
import { loadState } from "../verify/launch.ts";
import { readEvidenceFile, runDir, skillDir } from "../verify/paths.ts";
import { checkProof, evaluateDifferential } from "../verify/proof.ts";
import { checkStamp, type StampCheck } from "../verify/report.ts";

export const PR_USAGE = `Usage:
  plumb pr <base>                              Map freshness, impact, deep features, and uncovered entry points
  plumb pr <base> --run <id> [--base-run <id>]   Check proof against HEAD and write the PR report

/plumb-pr in Claude Code runs both, driving the features in between.
With /plumb-pr --differential, clean up the head run before launching a second run:
  plumb verify --launch --ref <merge-base> --expect <same file>
Clean up the base run and pass its id with --base-run.

Options:
  --json        Machine-readable output on stdout
  --cwd <dir>   Project root (default: current directory)
`;

interface PrPlan {
  base: string;
  mergeBase: string;
  changedFiles: number;
  map: { upToDate: boolean; stale: string[] };
  impact: Impact;
  drive: Array<{ id: string; recipe: string; reasons: string[] }>;
}

async function plan(root: string, base: string, config: Config, features: FeatureIndex): Promise<PrPlan> {
  const profile = loadValidProfile(root);
  const { mergeBase, files } = branchChanges(root, base);
  const { map } = await buildMap({ root, config, cache: "read-write" });
  const stale = staleMapFiles(root, map);
  const impact = computeImpact(map, files.filter((f) => !isIgnored(f, config)), features);
  const dir = skillDir(profile.app.slug);
  const drive = (impact.features ?? []).filter((f) => f.tier === "deep").map((f) => ({
    id: f.id, recipe: `${dir}/${features.features.find((x) => x.id === f.id)?.file ?? ""}`, reasons: f.reasons,
  }));
  return { base, mergeBase, changedFiles: files.length, map: { upToDate: stale.length === 0, stale }, impact, drive };
}

function entryLabel(e: Impact["uncoveredEntryPoints"][number]): string {
  return `${e.id} (${e.kind}, ${e.location.file}:${String(e.location.line)})`;
}

function formatPlan(p: PrPlan): string {
  const lines = [`plumb pr ${p.base} (merge base ${p.mergeBase.slice(0, 12)}): ${String(p.changedFiles)} changed files`];
  lines.push(`  map        ${p.map.upToDate ? "up to date" : `stale: run plumb map --update and commit .plumb/map (${String(p.map.stale.length)} files)`}`);
  lines.push(`  components ${p.impact.components.map((c) => c.id).join(", ") || "none"}`);
  const fastOnly = (p.impact.features ?? []).filter((f) => f.tier !== "deep").map((f) => f.id);
  if (fastOnly.length > 0) lines.push(`  fast-only  ${fastOnly.join(", ")} (covered by the gate)`);
  if (p.drive.length === 0) lines.push("  verify     nothing: no deep-tier feature is touched");
  for (const d of p.drive) lines.push(`  verify     ${d.id}  ${d.recipe}`, ...d.reasons.map((r) => `             ${r}`));
  lines.push("  uncovered", ...(p.impact.uncoveredEntryPoints.length === 0 ? ["    none"] : p.impact.uncoveredEntryPoints.map((e) => `    ${entryLabel(e)}`)));
  lines.push(`  /plumb-pr --differential: after cleaning up the head run, launch the base with plumb verify --launch --ref ${p.mergeBase} --expect <same file>; clean it up and pass --base-run <id>.`);
  return `${lines.join("\n")}\n`;
}

function runState(root: string, id: string) {
  try {
    return loadState(root, id);
  } catch (err) {
    // The proof evaluator already reports unreadable run state.
    if (!(err instanceof CouldNotCompleteError)) throw err;
    return null;
  }
}

/** Matches evaluateDifferential: only a check that read the base's artifact and found it false shows a difference. */
function baseFailed(baseDir: string, feature: string, check: Check): boolean {
  const result = evaluateCheck(baseDir, feature, check);
  return !result.ok && result.evidence;
}

interface RefuteReport {
  runId: string;
  verdicts: Array<{ feature: string; subFeature: string; verdict: string; reason: string }>;
}

function refuterVerdicts(dir: string, runId: string): RefuteReport["verdicts"] {
  let data: unknown;
  try {
    data = JSON.parse(readEvidenceFile(dir, "refute.json"));
  } catch {
    // Absent or unreadable verdicts are already handled by checkProof.
    return [];
  }
  if (!validate("verify-refute", data).ok) return [];
  const refute = data as RefuteReport;
  return refute.runId === runId ? refute.verdicts : [];
}

function markdownText(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/[&<>]/g, (c) => c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;")
    .replace(/[\\|`*_[\]]/g, "\\$&");
}

/** The PR report (doc 8): what changed, what was verified live, with evidence, and anything still open. */
function prReport(root: string, p: PrPlan, runId: string, check: StampCheck, options: {
  uncoveredMode: "warn" | "block";
  refute: boolean;
  differential: { id: string; differs: string[] } | null;
}): string {
  const dir = path.join(root, runDir(runId));
  const state = runState(root, runId);
  const loaded = state?.expect?.sha256 === undefined ? null : loadExpect(path.join(dir, "expect.json"));
  const expect = loaded?.ok === true && loaded.sha256 === state?.expect?.sha256 ? loaded.expect : null;
  const base = options.differential === null ? null : runState(root, options.differential.id);
  const baseDir = options.differential !== null && base?.commit === p.mergeBase && base.ref !== undefined
    && base.launched === true && base.cleanedUpAt != null && loaded?.ok === true && base.expect?.sha256 === loaded.sha256
    ? path.join(root, runDir(options.differential.id)) : null;
  const introduced: string[] = [];
  const lines = [`# Plumb PR verification: ${p.base}...HEAD`, "", `- Merge base: \`${p.mergeBase}\``, `- Changed files: ${String(p.changedFiles)}`, `- Impacted components: ${p.impact.components.map((c) => `\`${c.id}\``).join(", ") || "none"}`, `- Map: ${p.map.upToDate ? "up to date" : "stale (commit `plumb map --update`)"}`, `- Run: \`${runId}\` (evidence in \`${runDir(runId)}/\`)`, "", "## Intent", "", expect === null ? "No matching locked expectations." : markdownText(expect.intent), "", `## Result: ${check.ok ? "verified" : "not verified"}`, ""];
  for (const f of check.report?.features ?? []) {
    const touched = p.drive.some((d) => d.id === f.id);
    const locked = touched ? expect?.features.find((e) => e.id === f.id) : undefined;
    lines.push(`### ${f.id}${touched ? "" : " (not touched by this branch)"}`, "");
    for (const s of f.subFeatures) {
      lines.push(`- \`${s.id}\` **${s.status}** via ${s.entryPoint}: ${s.observed}${s.prerequisite === undefined ? "" : ` (missing: ${s.prerequisite})`}${s.artifacts.length === 0 ? "" : ` [${s.artifacts.map((a) => `\`${a}\``).join(", ")}]`}`);
      const sub = locked?.subFeatures.find((e) => e.id === s.id);
      if (sub === undefined) continue;
      lines.push("", "| Check | Expected | Actual | Pass |", "| --- | --- | --- | --- |");
      for (const c of sub.checks) {
        const result = evaluateCheck(dir, f.id, c);
        const label = c.describe ?? c.kind;
        lines.push(`| ${markdownText(label)} | ${markdownText(result.expected)} | ${markdownText(result.actual)} | ${result.ok ? "yes" : "no"} |`);
        if (s.status === "verified" && sub.introduced === true && result.ok && baseDir !== null && baseFailed(baseDir, f.id, c)) {
          introduced.push(`- ${f.id}/${s.id}: ${markdownText(c.describe ?? result.expected)} — base fail → head pass`);
        }
      }
      lines.push("");
    }
    lines.push("");
  }
  lines.push("## Refuter verdicts", "");
  const verdicts = options.refute ? refuterVerdicts(dir, runId) : [];
  if (verdicts.length === 0) lines.push(options.refute ? "No valid verdicts recorded." : "Disabled by configuration.");
  else for (const v of verdicts) lines.push(`- ${markdownText(v.feature)}/${markdownText(v.subFeature)}: **${v.verdict}** — ${markdownText(v.reason)}`);
  lines.push("", "## Log error explanations", "");
  const logErrors = check.report?.logErrors ?? [];
  if (logErrors.length === 0) lines.push("None recorded.");
  else for (const e of logErrors) lines.push(`- ${markdownText(e.at)} (${markdownText(e.subFeature)}): ${markdownText(e.reason)}`);
  lines.push("");
  if (options.differential !== null) {
    lines.push("## Differential", "", `Base run: \`${options.differential.id}\``, "", "### Introduced checks (base fail → head pass)", "",
      ...(introduced.length === 0 ? ["None demonstrated."] : introduced), "",
      "### Other behavior that differs from the base", "",
      ...(options.differential.differs.length === 0 ? ["None."] : options.differential.differs.map((key) => `- ${markdownText(key)}`)), "");
  }
  lines.push("## Uncovered entry points", "");
  if (p.impact.uncoveredEntryPoints.length === 0) lines.push("None.");
  else for (const e of p.impact.uncoveredEntryPoints) lines.push(`- ${options.uncoveredMode === "block" ? "Blocking" : "Warning"}: ${markdownText(entryLabel(e))}`);
  lines.push("");
  lines.push("## Open issues", "", ...(check.issues.length === 0 ? ["None."] : check.issues.map((i) => `- ${markdownText(i)}`)), "");
  return lines.join("\n");
}

export async function prCommand(argv: readonly string[], io: Io): Promise<ExitCode> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: { run: { type: "string" }, "base-run": { type: "string" }, json: { type: "boolean" }, cwd: { type: "string" }, help: { type: "boolean", short: "h" } },
    allowPositionals: true,
    strict: true,
  });
  if (values.help === true) {
    io.stdout(PR_USAGE);
    return ExitCode.Ok;
  }
  const [base, extra] = positionals;
  if (base === undefined) throw new UsageError("pr needs a base ref, e.g. plumb pr main");
  if (extra !== undefined) throw new UsageError(`unexpected argument "${extra}"`);
  if (values.run !== undefined) runDir(values.run);
  const baseRun = values["base-run"];
  if (baseRun !== undefined) {
    if (values.run === undefined) throw new UsageError("--base-run requires --run");
    runDir(baseRun);
  }
  const root = path.resolve(values.cwd ?? ".");
  const config = loadConfig(root);
  const features = loadFeatures(root);
  if (features === null) throw new CouldNotCompleteError(`${FEATURES_PATH} doesn't exist yet; /plumb-init generates it`);
  const p = await plan(root, base, config, features);
  if (values.run === undefined) {
    io.stdout(values.json === true ? `${JSON.stringify(p, null, 2)}\n` : formatPlan(p));
    return ExitCode.Ok;
  }
  const ids = p.drive.map((d) => d.id);
  const stamp = checkStamp(root, values.run, headTree(root), features, ids, "HEAD's tree");
  const uncovered = p.impact.uncoveredEntryPoints.map((e) => `uncovered entry point ${entryLabel(e)}`);
  const uncoveredMode = config.verify?.uncovered?.pr ?? "block";
  const warnings = uncoveredMode === "warn" ? uncovered : [];
  const issues = [...stamp.issues, ...checkProof(root, values.run, ids, config), ...(uncoveredMode === "block" ? uncovered : [])];
  const diff = baseRun === undefined ? null : evaluateDifferential(root, values.run, baseRun, ids);
  if (diff !== null) issues.push(...diff.issues);
  const baseState = baseRun === undefined ? null : runState(root, baseRun);
  if (baseRun !== undefined && baseState !== null && baseState.commit !== p.mergeBase) {
    issues.push(`base run ${baseRun} was launched at ${baseState.commit ?? "an unrecorded commit"}, not the merge base ${p.mergeBase}`);
  }
  const check = { ...stamp, ok: issues.length === 0, issues: [...new Set(issues)] };
  const differs = baseState?.commit === p.mergeBase ? diff?.differs ?? [] : [];
  const reportFile = `${runDir(values.run)}/pr-report.md`;
  mkdirSync(path.join(root, runDir(values.run)), { recursive: true });
  writeFileSync(path.join(root, reportFile), prReport(root, p, values.run, check, {
    uncoveredMode, refute: config.verify?.refute !== false, differential: baseRun === undefined ? null : { id: baseRun, differs },
  }));
  if (values.json === true) io.stdout(`${JSON.stringify({ ok: check.ok, report: reportFile, verified: check.verified, issues: check.issues, warnings, differs }, null, 2)}\n`);
  else io.stdout(`${check.ok ? "✓ PR verified" : "✗ PR not verified"}: ${check.verified.join(", ") || "nothing verified"}\n${check.issues.map((i) => `  ✗ ${i}\n`).join("")}${warnings.map((w) => `  warning: ${w}\n`).join("")}${differs.map((key) => `  differs from base: ${key}\n`).join("")}report: ${reportFile}\n`);
  return check.ok ? ExitCode.Ok : ExitCode.CheckFailed;
}
