import { createHash } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.ts";
import { type Check, type Expect, evaluateCheck } from "../src/verify/expect.ts";
import { scanLogErrors } from "../src/verify/logs.ts";
import { checkProof, evaluateDifferential } from "../src/verify/proof.ts";
import type { VerifyReport } from "../src/verify/report.ts";
import { tempDir } from "./helpers/project.ts";

const config: Config = { schemaVersion: 1 };
const runId = "run-head";
const featureIds = ["orders"];
const at = "2026-12-04T00:00:00Z";
const tree = "1".repeat(40);
const cases = [
  { id: "place", introduced: true, checks: [{ kind: "json", artifact: "orders/place.json", path: "response.status", equals: 201 }] },
  { id: "reject", control: true, checks: [{ kind: "text", artifact: "orders/reject.txt", contains: "invalid item" }] },
] satisfies Expect["features"][number]["subFeatures"];

function evidence() {
  const root = tempDir();
  function put(run: string, rel: string, value: string): void {
    const file = path.join(root, ".plumb/evidence", run, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, value);
  }
  const expectations: Expect = { schemaVersion: 1, intent: "Accept valid orders and reject invalid items.", intentSource: "task", features: [{ id: "orders", subFeatures: structuredClone(cases) }] };
  const report: VerifyReport = { schemaVersion: 1, runId, tree, features: [{
    id: "orders",
    subFeatures: [
      { id: "place", status: "verified", entryPoint: "POST /orders", artifacts: ["orders/place.json"], observed: "201 Created" },
      { id: "reject", status: "verified", entryPoint: "POST /orders", artifacts: ["orders/reject.txt"], observed: "400 invalid item" },
    ],
  }] };
  const refute = { schemaVersion: 1, runId, reviewer: "evidence-refuter", verdicts: [
    { feature: "orders", subFeature: "place", verdict: "confirmed", reason: "Read-back showed the new order." },
    { feature: "orders", subFeature: "reject", verdict: "confirmed", reason: "The request carried an invalid item." },
  ] };
  const state = {
    schemaVersion: 1, runId, tree, cleanedUpAt: at as string | null, expect: null as { sha256: string; lockedAt: string } | null,
    targets: [{ log: `.plumb/evidence/${runId}/logs/run-api.log` }], serviceLogs: [`.plumb/evidence/${runId}/logs/service-db.log`],
  };
  function lock(): void {
    const text = JSON.stringify(expectations);
    state.expect = { sha256: createHash("sha256").update(text).digest("hex"), lockedAt: at };
    put(runId, "expect.json", text);
  }
  const save = (): void => {
    put(runId, "run.json", JSON.stringify(state));
    put(runId, "report.json", JSON.stringify(report));
    put(runId, "refute.json", JSON.stringify(refute));
  };
  lock();
  save();
  put(runId, "orders/place.json", '{"response":{"status":201}}');
  put(runId, "orders/reject.txt", "400 invalid item");
  put(runId, "logs/run-api.log", "listening\n");
  put(runId, "logs/service-db.log", "ready\n");
  const check = (settings = config, features = featureIds): string[] => checkProof(root, runId, features, settings);
  return { root, check, put, save, lock, expectations, report, refute, state };
}

describe("locked proof", () => {
  it("accepts an honest drive and requires locked, unchanged expectations", () => {
    const e = evidence();
    expect(e.check()).toEqual([]);
    e.state.expect = null;
    e.save();
    expect(e.check().join("\n")).toContain("no expectations were locked at launch");
    e.lock();
    e.save();
    e.put(runId, "expect.json", `${JSON.stringify(e.expectations)}\n`);
    expect(e.check().join("\n")).toContain("no expectations were locked at launch");
  });

  it("requires scoped features and both kinds of expectation", () => {
    const e = evidence();
    expect(e.check(config, ["cart"])).toContain("cart: no locked non-control sub-feature");
    e.expectations.features[0]?.subFeatures.pop();
    e.lock();
    e.save();
    expect(e.check()).toContain("orders: no locked control sub-feature");
  });

  it("requires a reported result for each expectation, with verified main and control results", () => {
    const e = evidence();
    const f = e.report.features[0];
    f?.subFeatures.pop();
    e.save();
    expect(e.check()).toEqual(["orders: no verified control sub-feature", "orders/reject: missing from report.json"]);
    f?.subFeatures.push({ id: "reject", status: "verified-unreachable", entryPoint: "POST /orders", artifacts: [], observed: "Missing test key", prerequisite: "Test key" });
    e.save();
    expect(e.check()).toEqual(["orders: no verified control sub-feature"]);
    e.expectations.features[0]?.subFeatures.push({ id: "refund", checks: [{ kind: "text", artifact: "orders/refund.txt", contains: "refunded" }] });
    f?.subFeatures.push({ id: "refund", status: "verified-unreachable", entryPoint: "POST /refunds", artifacts: [], observed: "Missing test key", prerequisite: "Test key" });
    const control = f?.subFeatures.find((s) => s.id === "reject");
    if (control !== undefined) Object.assign(control, { status: "verified", artifacts: ["orders/reject.txt"], observed: "400 invalid item" });
    e.lock();
    e.save();
    expect(e.check()).toEqual([]);
    const place = f?.subFeatures.find((s) => s.id === "place");
    if (place !== undefined) Object.assign(place, { status: "failed", observed: "500" });
    e.save();
    expect(e.check()).toEqual(["orders: no verified non-control sub-feature", "orders/place failed: 500"]);
  });

  it("rejects a verified claim contradicted by a check and one that was never locked", () => {
    const e = evidence();
    e.put(runId, "orders/place.json", '{"response":{"status":200}}');
    e.report.features[0]?.subFeatures.push({ id: "refund", status: "verified", entryPoint: "POST /refunds", artifacts: ["orders/refund.txt"], observed: "refunded" });
    e.save();
    expect(e.check()).toContain("orders/place: verified claim contradicts the evidence; expected orders/place.json:response.status equals 201; actual 200");
    expect(e.check()).toContain("orders/refund: verified without a locked expectation");
  });

  it("requires the refuter's verdicts for this run unless disabled", () => {
    const e = evidence();
    rmSync(path.join(e.root, ".plumb/evidence", runId, "refute.json"));
    expect(e.check()).toEqual(["refute.json doesn't exist; run the evidence refuter"]);
    expect(e.check({ schemaVersion: 1, verify: { refute: false } })).toEqual([]);
    e.refute.runId = "run-other";
    e.save();
    expect(e.check()).toEqual(["refute.json names run run-other, not run-head"]);
    e.refute.runId = runId;
    e.refute.verdicts.pop();
    e.save();
    expect(e.check()).toEqual(["orders/reject: missing refuter verdict"]);
    e.refute.verdicts[0] = { feature: "orders", subFeature: "place", verdict: "refuted", reason: "Wrong app." };
    e.refute.verdicts.push({ feature: "orders", subFeature: "reject", verdict: "insufficient", reason: "No request evidence." });
    e.save();
    expect(e.check()).toEqual(["orders/place: refuter verdict refuted: Wrong app.", "orders/reject: refuter verdict insufficient: No request evidence."]);
    e.put(runId, "refute.json", "{}");
    expect(e.check().join("\n")).toContain("must have required property 'verdicts'");
  });

  it("only accepts log explanations attributed to locked controls", () => {
    const e = evidence();
    e.put(runId, "logs/run-api.log", "listening\nPOST /orders 502 4ms\n");
    const issue = "unexplained log error at logs/run-api.log:2: POST /orders 502 4ms";
    expect(e.check()).toEqual([issue]);
    e.report.logErrors = [{ at: "logs/run-api.log:2", subFeature: "orders/place", reason: "Expected rejection." }];
    e.save();
    expect(e.check()).toEqual([issue]);
    e.report.logErrors[0] = { at: "logs/run-api.log:2", subFeature: "orders/reject", reason: "The invalid item request triggered the error." };
    e.save();
    expect(e.check()).toEqual([]);
  });

  it("scans target and service logs with added and ignored patterns, and caps the issues", () => {
    const e = evidence();
    e.put(runId, "logs/run-api.log", "UnhandledPromiseRejection\nuncaughtException\nUncaught TypeError: example\nGET /orders 500\n⨯ unexpected exception");
    e.put(runId, "logs/service-db.log", `NOTICE: retry\nTypeError: known benign line\n${"PANIC: dropped event\n".repeat(22)}`);
    const settings: Config = { schemaVersion: 1, verify: { logErrors: { patterns: ["^PANIC:"], ignore: ["known benign"] } } };
    const found = scanLogErrors(e.root, runId, settings);
    expect(found.slice(0, 6).map((m) => m.at)).toEqual(["logs/run-api.log:1", "logs/run-api.log:2", "logs/run-api.log:3", "logs/run-api.log:4", "logs/run-api.log:5", "logs/service-db.log:3"]);
    expect(found).toHaveLength(27);
    expect(e.check(settings)).toHaveLength(21);
    expect(e.check(settings).at(-1)).toBe("7 more unexplained log errors");
  });

  it("doesn't count Next.js's list of disabled experiments as an error", () => {
    const e = evidence();
    e.put(runId, "logs/run-api.log", "⨯ ECONNRESET\n- Experiments (use with caution):\n  ✓ exampleFlag\n  ⨯ agentUpgrade\n\n  ⨯ ECONNRESET\n ⨯ Error: boom");
    expect(scanLogErrors(e.root, runId, { schemaVersion: 1 }).map((m) => m.at)).toEqual([
      "logs/run-api.log:1", "logs/run-api.log:6", "logs/run-api.log:7",
    ]);
  });
});

describe("CLI-evaluated checks", () => {
  const json = (assertion: { path: string } & ({ equals: unknown } | { contains: unknown } | { exists: true } | { absent: true })): Check => ({ kind: "json", artifact: "orders/data.json", ...assertion });
  const text = (assertion: { contains: string } | { notContains: string } | { matches: string }): Check => ({ kind: "text", artifact: "orders/data.txt", ...assertion });

  it("distinguishes absent from null, accesses own keys and array indices, and compares values deeply", () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, "orders"));
    writeFileSync(path.join(dir, "orders/data.json"), '{"items":[{"id":7,"name":"red mug"}],"note":null}');
    const checks: Array<[Check, boolean]> = [
      [json({ path: "", equals: { note: null, items: [{ name: "red mug", id: 7 }] } }), true],
      [json({ path: "items.0.id", equals: 7 }), true],
      [json({ path: "items.0.id", equals: "7" }), false],
      [json({ path: "items", contains: { name: "red mug", id: 7 } }), true],
      [json({ path: "items", contains: { name: "red mug" } }), false],
      [json({ path: "items.0.name", contains: "mug" }), true],
      [json({ path: "items.0.name", contains: 7 }), false],
      [json({ path: "note", exists: true }), true],
      [json({ path: "note", absent: true }), false],
      [json({ path: "items.1", absent: true }), true],
      [json({ path: "items.1", exists: true }), false],
      [json({ path: "items.length", absent: true }), true],
      [json({ path: "constructor", absent: true }), true],
    ];
    expect(checks.map(([c]) => evaluateCheck(dir, "orders", c).ok)).toEqual(checks.map(([, ok]) => ok));
    writeFileSync(path.join(dir, "orders/data.json"), "");
    expect(evaluateCheck(dir, "orders", json({ path: "unreadable", absent: true })).ok).toBe(false);
  });

  it("evaluates literal text and regexes, truncates actuals, and fails missing or out-of-scope artifacts", () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, "orders"));
    writeFileSync(path.join(dir, "orders/data.txt"), "tag [abc]\n");
    expect([
      text({ contains: "[abc]" }), text({ contains: "different" }), text({ notContains: "different" }),
      text({ notContains: "[abc]" }), text({ matches: "^tag \\[[a-z]{3}\\]\\n$" }), text({ matches: "^abc" }),
    ].map((c) => evaluateCheck(dir, "orders", c).ok)).toEqual([true, false, true, false, true, false]);
    writeFileSync(path.join(dir, "orders/data.txt"), "x".repeat(500));
    expect(evaluateCheck(dir, "orders", text({ contains: "z" })).actual).toBe(`"${"x".repeat(198)}…`);
    expect(evaluateCheck(dir, "orders", { ...text({ notContains: "anything" }), artifact: "orders/missing" }).ok).toBe(false);
    expect(evaluateCheck(dir, "other", text({ contains: "xxx" })).ok).toBe(false);
    symlinkSync("../secret.txt", path.join(dir, "orders/link"));
    writeFileSync(path.join(dir, "secret.txt"), "outside orders");
    expect(evaluateCheck(dir, "orders", { ...text({ contains: "outside" }), artifact: "orders/link" }).ok).toBe(false);
  });
});

describe("PR differential", () => {
  it("blocks introduced results already passing on base and lists other behavior that only passes on head", () => {
    const e = evidence();
    const base = "run-base";
    const state = { ...e.state, runId: base, ref: "HEAD~1", commit: tree, launched: true };
    const save = (): void => { e.put(base, "run.json", JSON.stringify(state)); };
    const diff = () => evaluateDifferential(e.root, runId, base, featureIds);
    save();
    e.put(base, "orders/place.json", '{"response":{"status":201}}');
    e.put(base, "orders/reject.txt", "400 invalid item");
    expect(diff()).toEqual({ issues: ["checks for orders/place already pass before the change; they don't prove it"], differs: [] });
    e.put(base, "orders/place.json", '{"response":{"status":404}}');
    expect(diff()).toEqual({ issues: [], differs: [] });
    e.put(base, "orders/reject.txt", "500 upstream failure");
    expect(diff()).toEqual({ issues: [], differs: ["orders/reject"] });
    state.cleanedUpAt = null;
    state.expect = { sha256: "wrong", lockedAt: at };
    e.put(base, "run.json", JSON.stringify({ ...state, ref: undefined }));
    expect(diff().issues).toEqual([
      "base run run-base is still running; clean it up first",
      "base run run-base must be launched with --ref",
      "head and base runs must lock the same expectations (expect.sha256)",
    ]);
  });

  it("blocks a base run that never finished launching or has no evidence for an introduced sub-feature", () => {
    const e = evidence();
    const base = "run-base";
    const state = { ...e.state, runId: base, ref: "HEAD~1", commit: tree };
    e.put(base, "run.json", JSON.stringify(state));
    e.put(base, "orders/place.json", '{"response":{"status":404}}');
    e.put(base, "orders/reject.txt", "400 invalid item");
    const diff = () => evaluateDifferential(e.root, runId, base, featureIds);
    expect(diff()).toEqual({ issues: ["base run run-base never finished launching"], differs: [] });
    e.put(base, "run.json", JSON.stringify({ ...state, launched: true }));
    expect(diff()).toEqual({ issues: [], differs: [] });
    rmSync(path.join(e.root, ".plumb/evidence", base, "orders"), { recursive: true });
    expect(diff()).toEqual({ issues: ["base run has no evidence for orders/place (orders/place.json); drive it on the base before comparing"], differs: [] });
  });
});
