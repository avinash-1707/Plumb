import { existsSync } from "node:fs";
import path from "node:path";
import type { Config } from "../config.ts";
import { CouldNotCompleteError } from "../errors.ts";
import { validate } from "../schema/validate.ts";
import { evaluateCheck, evaluateChecks, loadExpect } from "./expect.ts";
import { loadState, type RunState } from "./launch.ts";
import { scanLogErrors } from "./logs.ts";
import { readEvidenceFile, runDir } from "./paths.ts";
import { readReport } from "./report.ts";

interface Refute {
  runId: string;
  verdicts: Array<{ feature: string; subFeature: string; verdict: "confirmed" | "refuted" | "insufficient"; reason: string }>;
}

function refuteIssues(dir: string, runId: string, verified: ReadonlySet<string>): string[] {
  if (!existsSync(path.join(dir, "refute.json"))) return ["refute.json doesn't exist; run the evidence refuter"];
  let data: unknown;
  try {
    data = JSON.parse(readEvidenceFile(dir, "refute.json"));
  } catch (err) {
    return [`cannot read refute.json: ${err instanceof Error ? err.message : String(err)}`];
  }
  const schema = validate("verify-refute", data);
  if (!schema.ok) return schema.issues.map((i) => `refute.json ${i.path} ${i.message}`);
  const refute = data as Refute;
  if (refute.runId !== runId) return [`refute.json names run ${refute.runId}, not ${runId}`];
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const v of refute.verdicts) {
    const key = `${v.feature}/${v.subFeature}`;
    if (!verified.has(key)) continue;
    seen.add(key);
    if (v.verdict !== "confirmed") issues.push(`${key}: refuter verdict ${v.verdict}: ${v.reason}`);
  }
  for (const key of verified) if (!seen.has(key)) issues.push(`${key}: missing refuter verdict`);
  return issues;
}

function proofState(root: string, runId: string, issues: string[]): RunState | null {
  try {
    return loadState(root, runId);
  } catch (err) {
    if (!(err instanceof CouldNotCompleteError)) throw err;
    issues.push(err.message);
    return null;
  }
}

function lockedExpect(dir: string, state: RunState, issues: string[]) {
  if (state.expect?.sha256 === undefined) {
    issues.push(`${state.runId}: no expectations were locked at launch`);
    return null;
  }
  const loaded = loadExpect(path.join(dir, "expect.json"));
  if (!loaded.ok || loaded.sha256 !== state.expect.sha256) {
    issues.push(`${state.runId}: no expectations were locked at launch that match expect.json (missing, invalid, or changed)`);
    if (!loaded.ok) issues.push(...loaded.issues);
    return null;
  }
  return loaded.expect;
}

/** Adds deterministic proof checks to the caller's run/report checks. */
export function checkProof(root: string, runId: string, featureIds: readonly string[], config: Config): string[] {
  const issues: string[] = [];
  const state = proofState(root, runId, issues);
  if (state === null) return issues;
  const dir = path.join(root, runDir(runId));
  const expect = lockedExpect(dir, state, issues);
  const read = readReport(root, runId);
  if (read === null) return [...issues, `${runDir(runId)}/report.json doesn't exist`];
  if (!read.ok) return [...issues, ...read.issues];
  const { report } = read;
  const verified = new Set<string>();
  for (const id of featureIds) {
    const locked = expect?.features.find((f) => f.id === id)?.subFeatures ?? [];
    const reported = report.features.filter((f) => f.id === id).flatMap((f) => f.subFeatures);
    if (expect !== null) {
      for (const control of [false, true]) {
        const label = control ? "control" : "non-control";
        const candidates = locked.filter((s) => (s.control === true) === control);
        if (candidates.length === 0) issues.push(`${id}: no locked ${label} sub-feature`);
        else if (!candidates.some((s) => reported.some((r) => r.id === s.id && r.status === "verified"))) issues.push(`${id}: no verified ${label} sub-feature`);
      }
      for (const s of locked) if (!reported.some((r) => r.id === s.id)) issues.push(`${id}/${s.id}: missing from report.json`);
    }
    for (const s of reported) {
      const key = `${id}/${s.id}`;
      if (s.status === "failed") issues.push(`${key} failed: ${s.observed}`);
      if (s.status !== "verified") continue;
      verified.add(key);
      if (expect === null) continue;
      const definition = locked.find((l) => l.id === s.id);
      if (definition === undefined) issues.push(`${key}: verified without a locked expectation`);
      else for (const c of definition.checks) {
        const check = evaluateCheck(dir, id, c);
        if (!check.ok) issues.push(`${key}: verified claim contradicts the evidence; expected ${check.expected}; actual ${check.actual}`);
      }
    }
  }
  if (config.verify?.refute !== false) issues.push(...refuteIssues(dir, runId, verified));

  const controls = new Set(expect?.features.flatMap((f) => f.subFeatures.filter((s) => s.control === true).map((s) => `${f.id}/${s.id}`)));
  const explained = new Set(report.logErrors?.filter((e) => controls.has(e.subFeature)).map((e) => e.at));
  try {
    const unexplained = scanLogErrors(root, runId, config).filter((e) => !explained.has(e.at));
    issues.push(...unexplained.slice(0, 20).map((e) => `unexplained log error at ${e.at}: ${e.text}`));
    if (unexplained.length > 20) issues.push(`${String(unexplained.length - 20)} more unexplained log errors`);
  } catch (err) {
    if (!(err instanceof CouldNotCompleteError)) throw err;
    issues.push(err.message);
  }
  return issues;
}

/** The PR caller also checks base.commit against its computed merge base. */
export function evaluateDifferential(root: string, headRunId: string, baseRunId: string, featureIds: readonly string[]): { issues: string[]; differs: string[] } {
  const issues: string[] = [];
  const differs: string[] = [];
  const head = proofState(root, headRunId, issues);
  const base = proofState(root, baseRunId, issues);
  if (head === null || base === null) return { issues, differs };
  if (base.launched !== true) issues.push(`base run ${baseRunId} never finished launching`);
  if (base.cleanedUpAt == null) issues.push(`base run ${baseRunId} is still running; clean it up first`);
  if (base.ref === undefined || base.commit === undefined) issues.push(`base run ${baseRunId} must be launched with --ref`);
  if (head.expect?.sha256 === undefined || head.expect.sha256 !== base.expect?.sha256) issues.push(`head and base runs must lock the same expectations (expect.sha256)`);
  const headDir = path.join(root, runDir(headRunId));
  const expect = lockedExpect(headDir, head, issues);
  if (expect === null || issues.length > 0) return { issues, differs };
  const baseChecks = evaluateChecks(path.join(root, runDir(baseRunId)), expect, featureIds);
  const headChecks = evaluateChecks(headDir, expect, featureIds);
  const introduced = new Set(expect.features.flatMap((f) => f.subFeatures.filter((s) => s.introduced === true).map((s) => `${f.id}/${s.id}`)));
  for (const [i, s] of baseChecks.entries()) {
    const key = `${s.feature}/${s.subFeature}`;
    // A missing artifact means the base was never driven there, not that the base lacks the behavior.
    const demonstrated = s.checks.some((c) => !c.ok && c.evidence);
    const missing = s.checks.filter((c) => !c.evidence).map((c) => c.artifact);
    if (introduced.has(key)) {
      if (demonstrated) continue;
      if (missing.length > 0) issues.push(`base run has no evidence for ${key} (${[...new Set(missing)].join(", ")}); drive it on the base before comparing`);
      else issues.push(`checks for ${key} already pass before the change; they don't prove it`);
    } else if (demonstrated && headChecks[i]?.checks.every((c) => c.ok) === true) differs.push(key);
  }
  return { issues, differs };
}
