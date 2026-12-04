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
  it("touches a feature by its paths, and by a change in its component that no feature claims", () => {
    expect(computeImpact(map, ["api/orders.ts"], { features: [orders] }).features).toEqual([
      { id: "orders", tier: "deep", reasons: ["paths: api/orders.ts"] },
    ]);
    // Unclaimed: the map can't tell whether orders.ts calls it, so the component's features are touched.
    expect(computeImpact(map, ["api/internal.ts"], { features: [orders] }).features).toEqual([
      { id: "orders", tier: "deep", reasons: ["component:api changed in api/internal.ts, which no feature's paths cover"] },
    ]);
    // Claimed by another feature: scoped by that claim, so an unrelated feature of the same component stays out.
    const internal: Feature = { ...orders, id: "internal", paths: ["api/internal.ts"] };
    expect(computeImpact(map, ["api/internal.ts"], { features: [orders, internal] }).features).toEqual([
      { id: "internal", tier: "deep", reasons: ["paths: api/internal.ts"] },
    ]);
  });

  it("touches a feature when its component imports a changed component", () => {
    expect(computeImpact(map, ["db/index.ts"], { features: [orders] }).features).toEqual([
      { id: "orders", tier: "deep", reasons: ["component:api imports component:db"] },
    ]);
  });

  it("touches a feature whose entry point is defined in a changed file", () => {
    const routed = { ...orders, paths: [], entryPoints: ["entry:http:GET /new"] };
    const claimsNew: Feature = { ...orders, id: "zz-new", tier: "fast-only", paths: ["api/new.ts"], components: [] };
    expect(computeImpact(map, ["api/new.ts"], { features: [routed, claimsNew] }).features?.filter((f) => f.id === "orders")).toEqual([
      { id: "orders", tier: "deep", reasons: ["entry entry:http:GET /new changed (api/new.ts)"] },
    ]);
  });

  it("doesn't touch a feature through calls or shared writes, only through a redefined resource", () => {
    const db = "resource:db.Order";
    const wide: RepoMap = {
      ...map,
      manifest: { ...map.manifest, components: ["component:api", "component:db", "component:web"] },
      components: [
        { ...component("api", ["api/orders.ts"]), entryPoints: [{ ...newRoute, id: "entry:http:POST /orders", location: { file: "api/orders.ts", line: 9 } }], edges: [{ kind: "writes", to: db, evidence: [{ file: "api/orders.ts", line: 9 }], provenance }] },
        component("db", ["db/schema.prisma"]),
        { ...component("web", ["web/page.tsx"]), edges: [{ kind: "calls-http", to: "entry:http:POST /orders", evidence: [{ file: "web/page.tsx", line: 2 }], provenance }, { kind: "writes", to: db, evidence: [{ file: "web/page.tsx", line: 3 }], provenance }] },
      ],
      resources: { resources: [{ id: db, kind: "db-table", definedAt: { file: "db/schema.prisma", line: 1 }, provenance }] },
    };
    const search: Feature = { id: "search", tier: "deep", file: "features/search.md", paths: ["web/page.tsx"], components: ["component:web"], entryPoints: [] };
    // The web component calls the changed api and writes the same table: neither touches an unrelated web feature.
    expect(computeImpact(wide, ["api/orders.ts"], { features: [search] }).features).toEqual([]);
    expect(computeImpact(wide, ["db/schema.prisma"], { features: [search] }).features).toEqual([
      { id: "search", tier: "deep", reasons: [`component:web uses ${db}, whose definition changed`] },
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
