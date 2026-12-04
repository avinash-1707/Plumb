import type { FeatureIndex } from "../features.ts";
import { matchesAny } from "../glob.ts";
import { assignFiles } from "../map/assign.ts";
import { compareStrings } from "../map/serialize.ts";
import type { EntryKind, Loc, NodeId, RepoMap } from "../map/types.ts";

export interface ImpactedComponent {
  id: NodeId;
  /** Why it is in the set, e.g. "changed", "imports component:db", "writes resource:db.Order". */
  reasons: string[];
}

export interface Impact {
  changedFiles: string[];
  unassignedChangedFiles: string[];
  changedComponents: NodeId[];
  components: ImpactedComponent[];
  /** Resources the diff reads, writes, or redefines. */
  touchedResources: NodeId[];
  /**
   * Features the change touches (doc 13, P4): a changed file matches their paths, or one of their components is in
   * the impact set for a reason other than its own change. Null when .plumb/features.json doesn't exist yet.
   */
  features: TouchedFeature[] | null;
  /** Non-main entry points defined in a changed file that no feature lists. Empty without features.json. */
  uncoveredEntryPoints: Array<{ id: NodeId; kind: EntryKind; location: Loc }>;
}

export interface TouchedFeature {
  id: string;
  tier: "fast-only" | "deep";
  /** Why it is touched, e.g. "paths: apps/api/src/orders.ts" or "component:api imports component:db". */
  reasons: string[];
}

/**
 * The impact set (doc 3):
 *   changed components
 *   + reverse dependencies at depth 1 over imports
 *   + transitive reverse dependencies over contract edges (calls-http, publishes/consumes)
 *   + every component writing a resource the diff reads, writes, or redefines
 * Computed on the current map, so a fact the diff deleted no longer pulls anything in.
 */
export function computeImpact(map: RepoMap, changedFiles: readonly string[], features: FeatureIndex | null): Impact {
  const changed = new Set(changedFiles);
  const { byComponent, unassigned } = assignFiles(changedFiles, map.components);
  const changedComponents = [...byComponent].filter(([, files]) => files.length > 0).map(([id]) => id);

  const reasons = new Map<NodeId, Set<string>>();
  const add = (id: NodeId, reason: string): void => {
    reasons.set(id, (reasons.get(id) ?? new Set()).add(reason));
  };
  for (const id of changedComponents) add(id, "changed");

  // Depth 1 over imports.
  for (const c of map.components) {
    for (const e of c.edges) if (e.kind === "imports" && changedComponents.includes(e.to) && e.to !== c.id) add(c.id, `imports ${e.to}`);
  }

  // Transitive over contracts: a caller depends on the owner of the route it calls; a consumer on a queue's publishers.
  const ownersOf = new Map<NodeId, NodeId[]>();
  for (const c of map.components) for (const e of c.entryPoints) ownersOf.set(e.id, [...(ownersOf.get(e.id) ?? []), c.id]);
  const publishersOf = new Map<NodeId, NodeId[]>();
  for (const c of map.components) for (const e of c.edges) if (e.kind === "publishes") publishersOf.set(e.to, [...(publishersOf.get(e.to) ?? []), c.id]);
  const reached = new Set(changedComponents);
  const queue = [...changedComponents];
  for (let target = queue.shift(); target !== undefined; target = queue.shift()) {
    for (const c of map.components) {
      if (c.id === target) continue;
      for (const e of c.edges) {
        const viaRoute = e.kind === "calls-http" && (ownersOf.get(e.to) ?? []).includes(target);
        const viaQueue = e.kind === "consumes" && (publishersOf.get(e.to) ?? []).includes(target);
        if (!viaRoute && !viaQueue) continue;
        add(c.id, viaRoute ? `calls ${target} (${e.to})` : `consumes ${e.to} published by ${target}`);
        if (!reached.has(c.id)) {
          reached.add(c.id);
          queue.push(c.id);
        }
      }
    }
  }

  // Resources the diff touches, at file granularity.
  const touched = new Set<NodeId>();
  for (const c of map.components) {
    for (const e of c.edges) {
      if ((e.kind === "reads" || e.kind === "writes") && e.evidence.some((l) => changed.has(l.file))) touched.add(e.to);
    }
  }
  for (const r of map.resources.resources) if (r.definedAt !== null && changed.has(r.definedAt.file)) touched.add(r.id);
  for (const c of map.components) {
    for (const e of c.edges) if (e.kind === "writes" && touched.has(e.to)) add(c.id, `writes ${e.to}`);
  }

  // Feature scope uses only signals that are precise at feature level. Component-level `calls` and shared-resource
  // `writes` are left out: in a two-component app the UI calls every API route and both sides write the same tables,
  // so they touched every feature on any change. A call into changed code is caught exactly by the entry-point rule.
  const entryFile = new Map<NodeId, string>();
  for (const c of map.components) for (const e of c.entryPoints) if (changed.has(e.location.file)) entryFile.set(e.id, e.location.file);
  const redefined = map.resources.resources.filter((r) => r.definedAt !== null && changed.has(r.definedAt.file)).map((r) => r.id);
  const touchedFeatures: TouchedFeature[] | null =
    features === null
      ? null
      : features.features
          .map((f) => {
            const why: string[] = [];
            const file = changedFiles.find((c) => matchesAny(c, f.paths));
            if (file !== undefined) why.push(`paths: ${file}`);
            for (const id of f.entryPoints) {
              const at = entryFile.get(id);
              if (at !== undefined) why.push(`entry ${id} changed (${at})`);
            }
            for (const component of f.components) {
              for (const r of reasons.get(component) ?? []) if (r.startsWith("imports ")) why.push(`${component} ${r}`);
              const edges = map.components.find((c) => c.id === component)?.edges ?? [];
              for (const resource of redefined) {
                if (edges.some((e) => (e.kind === "reads" || e.kind === "writes") && e.to === resource)) why.push(`${component} uses ${resource}, whose definition changed`);
              }
            }
            return { id: f.id, tier: f.tier, reasons: [...new Set(why)].sort(compareStrings) };
          })
          .filter((f) => f.reasons.length > 0)
          .sort((a, b) => compareStrings(a.id, b.id));

  const covered = new Set((features?.features ?? []).flatMap((f) => f.entryPoints));
  const uncoveredEntryPoints =
    features === null
      ? []
      : map.components
          .flatMap((c) => c.entryPoints)
          .filter((e) => e.kind !== "main" && changed.has(e.location.file) && !covered.has(e.id))
          .filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i)
          .map((e) => ({ id: e.id, kind: e.kind, location: e.location }))
          .sort((a, b) => compareStrings(a.id, b.id));

  return {
    changedFiles: [...changedFiles].sort(compareStrings),
    unassignedChangedFiles: unassigned.sort(compareStrings),
    changedComponents: changedComponents.sort(compareStrings),
    components: [...reasons]
      .map(([id, rs]) => ({ id, reasons: [...rs].sort(compareStrings) }))
      .sort((a, b) => compareStrings(a.id, b.id)),
    touchedResources: [...touched].sort(compareStrings),
    features: touchedFeatures,
    uncoveredEntryPoints,
  };
}
