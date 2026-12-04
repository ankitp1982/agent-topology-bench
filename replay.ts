import { readFileSync } from "node:fs";
import { terminalNodeIds, type RecordedDataset, type RecordedRun, type WorkloadScenario } from "./trace_recorder.ts";
import { analyzeTopology, type ExecutionTopology } from "./topology.ts";

export type { RecordedDataset, RecordedRun, WorkloadScenario } from "./trace_recorder.ts";

export interface SimulationOutcome {
  strategy: ExecutionTopology | "auto_routed";
  accuracyRate: number;
  avgTokens: number;
  p95RoutingMs: number;
  scoredRuns: number;
}

export class MissingTraceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingTraceError";
  }
}

const DEFAULT_TRACE_URL = new URL("./traces/recorded_runs.json", import.meta.url);

export function loadRecordedTraces(path: string | URL = DEFAULT_TRACE_URL): RecordedDataset {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as RecordedDataset;
  if (!parsed || !Array.isArray(parsed.scenarios) || parsed.scenarios.length === 0 || !Array.isArray(parsed.runs)) {
    throw new Error("Invalid recorded trace dataset");
  }
  return parsed;
}

function extractSingle(segment: string, mode: ScoringMode): string | null {
  const tagged = segment.match(/ANSWER:\s*([^\n\r|]+)/i);
  if (tagged?.[1]) return tagged[1].trim().replace(/[.,;]+$/, "").replace(/\s*,\s*/g, ",");
  if (mode !== "legacy") return null;
  const nums = segment.match(/-?\d+(?:\.\d+)?/g);
  return nums && nums.length > 0 ? nums[nums.length - 1]! : null;
}

export function extractAnswer(output: string, mode: ScoringMode = "terminal"): string | null {
  if (!output.trim()) return null;
  if (output.includes("|")) {
    const parts = output.split("|").map((p) => extractSingle(p, mode));
    return parts.every((p) => p !== null) ? parts.join(",") : null;
  }
  return extractSingle(output, mode);
}

export function scoreRecordedRun(run: RecordedRun, expected: string, mode: ScoringMode = "terminal"): boolean {
  if (run.status !== "completed") return false;
  const actual = extractAnswer(run.output, mode);
  return actual !== null && actual.toLowerCase() === expected.trim().replace(/\s*,\s*/g, ",").toLowerCase();
}

export type ScoringMode = "terminal" | "legacy";

export function scoreScenarioRun(run: RecordedRun, scenario: WorkloadScenario, mode: ScoringMode): boolean {
  if (run.status !== "completed") return false;
  if (mode === "legacy" || run.strategy === "single_agent") {
    return scoreRecordedRun(run, scenario.expected, mode);
  }

  const required = terminalNodeIds(scenario.nodes);
  const recordedOrder = run.strategy === "parallel_fanout"
    ? scenario.nodes.map(node => node.id)
    : required;
  let outputs: Map<string, string>;
  if (run.nodeOutputs) {
    outputs = new Map(run.nodeOutputs.map(node => [node.id, node.output]));
    if (outputs.size !== run.nodeOutputs.length) {
      throw new MissingTraceError(`Duplicate node outputs in ${run.scenario} (${run.strategy})`);
    }
  } else {
    // The original cassette stored answers in planned-node order, without IDs.
    const segments = run.output.split("|");
    if (segments.length !== recordedOrder.length || segments.some(segment => !segment.trim())) {
      throw new MissingTraceError(`Ambiguous legacy output for ${run.scenario} (${run.strategy})`);
    }
    outputs = new Map(recordedOrder.map((id, index) => [id, segments[index]!]));
  }
  const answers = required.map(id => {
    const output = outputs.get(id);
    if (output === undefined) {
      throw new MissingTraceError(`Missing terminal output ${id} in ${run.scenario} (${run.strategy})`);
    }
    return extractSingle(output, mode);
  });
  return answers.every(answer => answer !== null)
    && answers.join(",").toLowerCase() === scenario.expected.trim().replace(/\s*,\s*/g, ",").toLowerCase();
}

export function runReplaySuite(
  dataset: RecordedDataset, strategy: ExecutionTopology | "auto_routed", mode: ScoringMode = "terminal",
): SimulationOutcome {
  if (dataset.scenarios.length === 0) throw new Error("Trace dataset has no scenarios");
  const byKey = new Map<string, RecordedRun>();
  for (const run of dataset.runs) {
    const key = `${run.scenario}::${run.strategy}`;
    if (byKey.has(key)) throw new MissingTraceError(`Duplicate recorded trace for ${key}`);
    if (!Number.isSafeInteger(run.totalTokens) || run.totalTokens < 0) {
      throw new MissingTraceError(`Invalid token usage for ${key}`);
    }
    byKey.set(key, run);
  }
  let wins = 0, totalTokens = 0;
  const routingLatenciesMs: number[] = [];

  for (const s of dataset.scenarios) {
    const t0 = performance.now();
    const chosen = strategy === "auto_routed" ? analyzeTopology(s.nodes).topology : strategy;
    routingLatenciesMs.push(performance.now() - t0);
    const run = byKey.get(`${s.name}::${chosen}`);
    if (!run) throw new MissingTraceError(`Missing recorded trace for ${s.name} (${chosen})`);
    if (scoreScenarioRun(run, s, mode)) wins += 1;
    totalTokens += run.totalTokens;
  }

  routingLatenciesMs.sort((a, b) => a - b);
  const p95Idx = Math.min(routingLatenciesMs.length - 1, Math.floor(routingLatenciesMs.length * 0.95));
  return {
    strategy,
    accuracyRate: Number(((wins / dataset.scenarios.length) * 100).toFixed(1)),
    avgTokens: Math.round(totalTokens / dataset.scenarios.length),
    p95RoutingMs: Number((routingLatenciesMs[p95Idx] ?? 0).toFixed(4)),
    scoredRuns: dataset.scenarios.length,
  };
}
