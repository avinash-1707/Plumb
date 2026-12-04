import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validate } from "../schema/validate.ts";
import { readEvidenceFile, staysInside } from "./paths.ts";

export type Check = { artifact: string; describe?: string } & (
  | ({ kind: "json"; path: string } & ({ equals: unknown } | { contains: unknown } | { exists: true } | { absent: true }))
  | ({ kind: "text" } & ({ contains: string } | { notContains: string } | { matches: string }))
);

export interface Expect {
  schemaVersion: 1;
  intent: string;
  intentSource: "commit-message" | "task" | "pr" | "issue" | "recipe";
  features: Array<{ id: string; subFeatures: Array<{ id: string; control?: boolean; introduced?: boolean; checks: Check[] }> }>;
}

function artifactPath(artifact: string, feature: string): string | null {
  const rel = path.posix.normalize(artifact);
  return staysInside(rel) && rel.startsWith(`${feature}/`) && rel.length > feature.length + 1 ? rel : null;
}

export function loadExpect(file: string): { ok: true; expect: Expect; bytes: Buffer; sha256: string } | { ok: false; issues: string[] } {
  let bytes: Buffer;
  let data: unknown;
  try {
    if (!statSync(file).isFile()) return { ok: false, issues: ["expectations must be a file"] };
    bytes = readFileSync(file);
    data = JSON.parse(bytes.toString("utf8"));
  } catch (err) {
    return { ok: false, issues: [`cannot read expectations: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const schema = validate("verify-expect", data);
  if (!schema.ok) return { ok: false, issues: schema.issues.map((i) => `expect.json ${i.path} ${i.message}`) };
  const expect = data as Expect;
  const issues: string[] = [];
  const features = new Set<string>();
  for (const feature of expect.features) {
    if (features.has(feature.id)) issues.push(`expect.json repeats feature ${feature.id}`);
    features.add(feature.id);
    const subs = new Set<string>();
    for (const sub of feature.subFeatures) {
      const id = `${feature.id}/${sub.id}`;
      if (subs.has(sub.id)) issues.push(`expect.json repeats ${id}`);
      subs.add(sub.id);
      for (const check of sub.checks) {
        if (artifactPath(check.artifact, feature.id) === null) issues.push(`${id}: ${check.artifact} must be under ${feature.id}/ in the run directory`);
        if (check.kind === "text" && "matches" in check) {
          try {
            new RegExp(check.matches);
          } catch {
            issues.push(`${id}: invalid regex ${JSON.stringify(check.matches)}`);
          }
        }
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, expect, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function jsonAt(value: unknown, dotPath: string): unknown {
  if (dotPath === "") return value;
  for (const key of dotPath.split(".")) {
    if (typeof value !== "object" || value === null || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export interface CheckResult {
  ok: boolean;
  /** False when the artifact is missing or unreadable: the check failed for lack of evidence, not on the evidence. */
  evidence: boolean;
  expected: string;
  actual: string;
}

function displayed(value: unknown): string {
  return value === undefined ? "<absent>" : JSON.stringify(value);
}

export function evaluateCheck(runDirAbs: string, feature: string, check: Check): CheckResult {
  const assertion = "equals" in check ? `equals ${displayed(check.equals)}`
    : "contains" in check ? `contains ${displayed(check.contains)}`
    : "notContains" in check ? `does not contain ${displayed(check.notContains)}`
    : "matches" in check ? `matches /${check.matches}/`
    : "exists" in check ? "exists" : "is absent";
  const expected = `${check.artifact}${check.kind === "json" && check.path !== "" ? `:${check.path}` : ""} ${assertion}`;
  const result = (ok: boolean, actual: string, evidence = true): CheckResult => ({ ok, evidence, expected, actual: actual.length > 200 ? `${actual.slice(0, 199)}…` : actual });
  const rel = artifactPath(check.artifact, feature);
  if (rel === null) return result(false, `artifact must be under ${feature}/`, false);
  let actual: unknown;
  try {
    const text = readEvidenceFile(runDirAbs, rel, feature);
    if (check.kind === "text") {
      const ok = "contains" in check ? text.includes(check.contains)
        : "notContains" in check ? !text.includes(check.notContains) : new RegExp(check.matches).test(text);
      return result(ok, displayed(text));
    }
    actual = jsonAt(JSON.parse(text) as unknown, check.path);
  } catch (err) {
    return result(false, err instanceof Error ? err.message : String(err), false);
  }
  const ok = "equals" in check ? isDeepStrictEqual(actual, check.equals)
    : "contains" in check ? (typeof actual === "string" && typeof check.contains === "string" && actual.includes(check.contains))
      || (Array.isArray(actual) && actual.some((item: unknown) => isDeepStrictEqual(item, check.contains)))
    : "exists" in check ? actual !== undefined : actual === undefined;
  return result(ok, displayed(actual));
}

export function evaluateChecks(runDirAbs: string, expect: Expect, featureIds: readonly string[]): Array<{ feature: string; subFeature: string; checks: Array<CheckResult & { artifact: string }> }> {
  return expect.features.filter((f) => featureIds.includes(f.id)).flatMap((f) =>
    f.subFeatures.map((s) => ({ feature: f.id, subFeature: s.id, checks: s.checks.map((c) => ({ ...evaluateCheck(runDirAbs, f.id, c), artifact: c.artifact })) })));
}
