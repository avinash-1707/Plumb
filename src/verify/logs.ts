import path from "node:path";
import type { Config } from "../config.ts";
import { CouldNotCompleteError } from "../errors.ts";
import { loadState } from "./launch.ts";
import { readEvidenceFile, runDir } from "./paths.ts";

const DEFAULT_PATTERNS = [
  /\bUnhandled(Promise)?Rejection\b/,
  /\buncaughtException\b/,
  /^\s*(?:Uncaught\s+)?[A-Z]\w*Error\b[:\s]/,
  /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+5\d\d\b/,
  /^\s*⨯\s/,
];

function patterns(sources: string[], setting: string): RegExp[] {
  return sources.map((source) => {
    try {
      return new RegExp(source);
    } catch {
      throw new CouldNotCompleteError(`invalid regex in verify.logErrors.${setting}: ${JSON.stringify(source)}`);
    }
  });
}

export function scanLogErrors(root: string, runId: string, config: Config): Array<{ at: string; text: string }> {
  const state = loadState(root, runId);
  const dir = runDir(runId);
  const added = patterns(config.verify?.logErrors?.patterns ?? [], "patterns");
  const ignore = patterns(config.verify?.logErrors?.ignore ?? [], "ignore");
  const match = [...DEFAULT_PATTERNS, ...added];
  const targetLogs = Array.isArray(state.targets) ? state.targets.map((t) => t.log) : [];
  const logs = new Set([...targetLogs, ...(state.serviceLogs ?? [])]);
  const errors: Array<{ at: string; text: string }> = [];
  for (const log of logs) {
    // Launch stores paths relative to the project root; reports cite them relative to the run directory.
    const rel = log.startsWith(`${dir}/`) ? log.slice(dir.length + 1) : log;
    let text: string;
    try {
      text = readEvidenceFile(path.join(root, dir), rel, "logs");
    } catch (err) {
      throw new CouldNotCompleteError(`cannot scan run log ${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (text === "") continue;
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    let inExperiments = false;
    for (const [i, line] of lines.entries()) {
      // Next.js uses its error glyph for disabled flags in this startup list.
      const experiment: boolean = inExperiments && /^ {2}[✓⨯·?] [A-Za-z][\w-]*(?:[: ].*)?$/.test(line);
      inExperiments = experiment || line === "- Experiments (use with caution):";
      const disabledFlag = experiment && /^ {2}⨯ [A-Za-z][\w-]*$/.test(line);
      const candidates = disabledFlag ? added : match;
      if (candidates.some((re) => re.test(line)) && !ignore.some((re) => re.test(line))) errors.push({ at: `${rel}:${String(i + 1)}`, text: line });
    }
  }
  return errors;
}
