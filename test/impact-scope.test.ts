import { describe, expect, it } from "vitest";
import type { Feature } from "../src/features.ts";
import { computeImpact } from "../src/impact/impact.ts";
import type { Component, EntryPoint, Provenance, RepoMap } from "../src/map/types.ts";

const provenance: Provenance = { source: "extracted", extractor: "fixture" };
const newRoute: EntryPoint = {
  id: "entry:http:GET /new",
  kind: "http",
  location: { file: "api/new.ts", line: 3 },
  provenance,
};

function component(name: string, files: string[]): Component {
  return {
    id: `component:${name}`, kind: "package", root: name, include: [`${name}/**`], language: ["typescript"],
    framework: [], files: Object.fromEntries(files.map((file) => [file, "fixture"])),
    entryPoints: [], exports: [], edges: [], state: [], summaryStatus: "missing",
  };
}

const map: RepoMap = {
  manifest: { schemaVersion: 1, builtAtCommit: "fixture", extractors: {}, components: ["component:api", "component:db"], unassignedFiles: [], extractorFailures: [] },
  components: [
    {
      ...component("api", ["api/orders.ts", "api/new.ts", "api/internal.ts"]),
      entryPoints: [newRoute, { id: "entry:main:api/new.ts", kind: "main", location: newRoute.location, provenance }],
      edges: [{ kind: "imports", to: "component:db", evidence: [{ file: "api/orders.ts", line: 1 }], provenance }],
    },
    component("db", ["db/index.ts"]),
  ],
  resources: { resources: [] },
};

const orders: Feature = {
  id: "orders", tier: "deep", file: "features/orders.md", paths: ["api/orders.ts"], components: ["component:api"], entryPoints: [],
};

describe("map-based feature scope", () => {
  it("touches a feature by its paths, but not by an unrelated change in its own component", () => {
    expect(computeImpact(map, ["api/orders.ts"], { features: [orders] }).features).toEqual([
      { id: "orders", tier: "deep", reasons: ["paths: api/orders.ts"] },
    ]);
    expect(computeImpact(map, ["api/internal.ts"], { features: [orders] }).features).toEqual([]);
  });

  it("touches a feature when its component imports a changed component", () => {
    expect(computeImpact(map, ["db/index.ts"], { features: [orders] }).features).toEqual([
      { id: "orders", tier: "deep", reasons: ["component:api imports component:db"] },
    ]);
  });

  it("reports a changed route only when no feature lists it, and never reports the main entry point", () => {
    expect(computeImpact(map, ["api/new.ts"], { features: [orders] }).uncoveredEntryPoints).toEqual([
      { id: "entry:http:GET /new", kind: "http", location: { file: "api/new.ts", line: 3 } },
    ]);
    const covering = { ...orders, entryPoints: ["entry:http:GET /new"] };
    expect(computeImpact(map, ["api/new.ts"], { features: [covering] }).uncoveredEntryPoints).toEqual([]);
    expect(computeImpact(map, ["api/internal.ts"], { features: [orders] }).uncoveredEntryPoints).toEqual([]);
    expect(computeImpact(map, ["api/new.ts"], null).uncoveredEntryPoints).toEqual([]);
  });
});
