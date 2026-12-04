import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { headTree } from "../src/git.ts";
import { main } from "../src/main.ts";
import type { Profile } from "../src/profile/types.ts";
import type { Expect } from "../src/verify/expect.ts";
import type { VerifyReport } from "../src/verify/report.ts";
import { commit, makeProject } from "./helpers/project.ts";

const profile: Profile = {
  schemaVersion: 1, app: { name: "Fixture", slug: "fixture" }, strategy: "api-backend", packageManager: "npm",
  install: null, build: null, checks: { lint: null, typecheck: null, unit: null, integration: null, e2e: null },
  run: [{ name: "api", start: { cmd: "node app.js", cwd: ".", timeoutSec: 20 }, ready: { kind: "http", url: "http://localhost:4000/orders", expectStatus: 200 }, stop: "signal", port: 4000, portEnv: "PORT" }],
  services: [], env: [], ui: { present: false, framework: null, baseUrl: null, harness: null, authRequired: false }, unknowns: [], evidence: {},
};
const app = 'const express = require("express");\nconst app = express();\napp.post("/orders", (req, res) => res.sendStatus(404));\n';
const mergeRef = "HEAD^";
const runId = "head-run";
const baseRunId = "base-run";
const at = "2026-12-04T00:00:00Z";

function fixture(uncovered?: "block" | "warn") {
  const root = makeProject({
    ".gitignore": "node_modules/\n.plumb/cache/\n.plumb/evidence/\n",
    ".plumb/profile.json": JSON.stringify(profile),
    ".plumb/config.json": JSON.stringify({ schemaVersion: 1, ...(uncovered === "warn" ? { verify: { uncovered: { pr: "warn" } } } : {}) }),
    ".plumb/features.json": JSON.stringify({ features: [{
      id: "orders", tier: "deep", file: "features/orders.md", paths: ["app.js"], components: [], entryPoints: ["entry:http:POST /orders"],
    }] }),
    "package.json": JSON.stringify({ name: "fixture", dependencies: { express: "5.0.0" } }),
    "node_modules/express/package.json": JSON.stringify({ name: "express", version: "5.0.0", main: "index.js" }),
    "node_modules/express/index.js": "module.exports = () => ({});\n",
    "app.js": app,
  });
  commit(root, { "app.js": app.replace("404", "201") + (uncovered === undefined ? "" : 'app.get("/refunds", (req, res) => res.sendStatus(200));\n') }, "accept orders");
  const mergeBase = execFileSync("git", ["rev-parse", mergeRef], { cwd: root, encoding: "utf8" }).trim();
  const tree = headTree(root);

  const expectation: Expect = { schemaVersion: 1, intentSource: "pr", intent: "Accept valid orders and reject malformed orders.", features: [{
    id: "orders",
    subFeatures: [
      { id: "place", introduced: true, checks: [{ describe: "Valid order is created", kind: "json", artifact: "orders/place.json", path: "status", equals: 201 }] },
      { id: "reject", control: true, checks: [{ kind: "json", artifact: "orders/reject.json", path: "status", equals: 400 }] },
    ],
  }] };
  const locked = JSON.stringify(expectation);
  const lock = { sha256: createHash("sha256").update(locked).digest("hex"), lockedAt: at };
  function put(run: string, rel: string, text: string): void {
    const file = path.join(root, ".plumb/evidence", run, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const report: VerifyReport = { schemaVersion: 1, runId, tree, features: [{
    id: "orders",
    subFeatures: [
      { id: "place", status: "verified", entryPoint: "POST /orders", artifacts: ["orders/place.json"], observed: "201 Created" },
      { id: "reject", status: "verified", entryPoint: "POST /orders", artifacts: ["orders/reject.json"], observed: "400 Invalid order" },
    ],
  }], logErrors: [{ at: "logs/api.log:1", subFeature: "orders/reject", reason: "The malformed request triggered a validation error." }] };
  const apiLog = `.plumb/evidence/${runId}/logs/api.log`;
  put(runId, "run.json", JSON.stringify({ schemaVersion: 1, runId, tree, cleanedUpAt: at, expect: lock, targets: [{ log: apiLog }] }));
  put(runId, "expect.json", locked);
  put(runId, "report.json", JSON.stringify(report));
  put(runId, "report.md", "# Verification\n");
  put(runId, "refute.json", JSON.stringify({
    schemaVersion: 1, runId, reviewer: "evidence-refuter",
    verdicts: [
      { feature: "orders", subFeature: "place", verdict: "confirmed", reason: "The response showed the created order." },
      { feature: "orders", subFeature: "reject", verdict: "confirmed", reason: "The malformed order was rejected." },
    ],
  }));
  put(runId, "orders/place.json", '{"status":201}');
  put(runId, "orders/reject.json", '{"status":400}');
  put(runId, "logs/api.log", "ValidationError: malformed order\n");

  function writeBase(status: number, baseCommit = mergeBase): void {
    put(baseRunId, "run.json", JSON.stringify({ schemaVersion: 1, runId: baseRunId, ref: baseCommit, commit: baseCommit, cleanedUpAt: at, expect: lock, launched: true }));
    put(baseRunId, "expect.json", locked);
    put(baseRunId, "orders/place.json", JSON.stringify({ status }));
    put(baseRunId, "orders/reject.json", '{"status":404}');
  }
  async function pr(...args: string[]) {
    let stdout = "";
    let stderr = "";
    const code = await main(["pr", mergeRef, "--cwd", root, ...args], { stdout: (t) => { stdout += t; }, stderr: (t) => { stderr += t; } });
    return { code, stdout, stderr };
  }
  return {
    pr, put, mergeBase, writeBase, headCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    verdict: (...args: string[]) => pr("--run", runId, ...args),
    report: () => readFileSync(path.join(root, ".plumb/evidence", runId, "pr-report.md"), "utf8"),
  };
}

describe("plumb pr proof", () => {
  it("reports feature reasons, uncovered entry points, and the exact ref for differential runs", async () => {
    const f = fixture("block");
    const plan = await f.pr();
    expect(plan.code).toBe(0);
    expect(plan.stdout).toContain("paths: app.js");
    expect(plan.stdout).toContain("uncovered\n    entry:http:GET /refunds (http, app.js:4)");
    expect(plan.stdout).toContain(`/plumb-pr --differential: after cleaning up the head run, launch the base with plumb verify --launch --ref ${f.mergeBase} --expect <same file>`);
    const json = await f.pr("--json");
    expect(JSON.parse(json.stdout)).toMatchObject({ mergeBase: f.mergeBase, drive: [{ id: "orders", reasons: ["entry entry:http:POST /orders changed (app.js)", "paths: app.js"] }] });
  });

  it("passes with locked proof and writes the intent, checks table, refuter verdicts, and log explanation", async () => {
    const f = fixture();
    const result = await f.verdict("--json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, verified: ["orders"], issues: [], warnings: [] });
    const report = f.report();
    expect(report).toContain("Accept valid orders and reject malformed orders.");
    expect(report).toContain("| Check | Expected | Actual | Pass |");
    expect(report).toContain("| Valid order is created | orders/place.json:status equals 201 | 201 | yes |");
    expect(report).toContain("| json | orders/reject.json:status equals 400 | 400 | yes |");
    expect(report).toContain("orders/reject: **confirmed** — The malformed order was rejected.");
    expect(report).toContain("logs/api.log:1 (orders/reject): The malformed request triggered a validation error.");

    f.put(runId, "orders/place.json", '{"status":200}');
    expect((await f.verdict()).code).toBe(1);
    expect(f.report()).toContain("| Valid order is created | orders/place.json:status equals 201 | 200 | no |");
    expect(f.report()).toContain("orders/place: verified claim contradicts the evidence");
  });

  it("blocks uncovered entry points by default", async () => {
    const f = fixture("block");
    const result = await f.verdict("--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, issues: ["uncovered entry point entry:http:GET /refunds (http, app.js:4)"], warnings: [] });
    expect(f.report()).toContain("Blocking: entry:http:GET /refunds");
  });

  it("passes and warns instead with verify.uncovered.pr set to warn", async () => {
    const f = fixture("warn");
    const result = await f.verdict();
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("warning: uncovered entry point entry:http:GET /refunds (http, app.js:4)");
    expect(f.report()).toContain("Warning: entry:http:GET /refunds");
  });

  it("blocks when the introduced check already passes on base, but passes and shows the difference when it fails there", async () => {
    const f = fixture();
    f.writeBase(201);
    const failed = await f.verdict("--base-run", baseRunId, "--json");
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stdout)).toMatchObject({ issues: ["checks for orders/place already pass before the change; they don't prove it"] });
    f.writeBase(404);
    const passed = await f.verdict("--base-run", baseRunId, "--json");
    expect(passed.code).toBe(0);
    expect(JSON.parse(passed.stdout)).toMatchObject({ issues: [], differs: ["orders/reject"] });
    expect(f.report()).toContain("orders/place: Valid order is created — base fail → head pass");
    expect(f.report()).toContain("### Other behavior that differs from the base\n\n- orders/reject");
  });

  it("rejects a base run recorded at the wrong commit even when its checks distinguish the runs", async () => {
    const f = fixture();
    f.writeBase(404, f.headCommit);
    const result = await f.verdict("--base-run", baseRunId, "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ issues: [`base run ${baseRunId} was launched at ${f.headCommit}, not the merge base ${f.mergeBase}`], differs: [] });
  });
});
