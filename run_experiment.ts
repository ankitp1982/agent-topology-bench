import { loadRecordedTraces, runReplaySuite } from "./replay.ts";
import { analyzeTopology, type TaskNode } from "./topology.ts";

function measureLargeDagRoutingMs(nodeCount: number): number {
  const nodes: TaskNode[] = [];
  for (let i = 0; i < nodeCount; i++) {
    nodes.push({
      id: `n_${i}`,
      dependsOn: i === 0 ? [] : [`n_${Math.floor((i - 1) / 2)}`],
      estimatedTokens: 500,
    });
  }
  const t0 = performance.now();
  analyzeTopology(nodes);
  return Number((performance.now() - t0).toFixed(4));
}

const options = process.argv.slice(2);
const legacy = options[0] === "--legacy";
if (legacy) options.shift();
if (options.length && (options[0] !== "--dataset" || options.length !== 2)) {
  throw new Error("Usage: node run_experiment.ts [--legacy] [--dataset CAPTURE.json]");
}
const dataset = loadRecordedTraces(options[1]);
const mode = legacy ? "legacy" : "terminal";
if (dataset.capture) {
  console.log(`Workloads: ${dataset.capture.workloadsSha256}`);
  console.log(`Recorder: ${dataset.capture.recorderSha256}`);
  console.log(`Output cap: ${dataset.capture.maxOutputTokens}`);
  const calls = dataset.runs.flatMap(run => run.calls ?? []);
  const versions = [...new Set(calls.flatMap(call => call.modelVersion ?? []))].sort();
  console.log(`Model versions: ${versions.join(", ") || "unreported"}`);
  console.log(`MAX_TOKENS: ${calls.filter(call => call.finishReason === "MAX_TOKENS").length}; unknown reason: ${calls.filter(call => !call.finishReason).length}; failed runs: ${dataset.runs.filter(run => run.status !== "completed").length}`);
}

console.log(`Scoring: ${mode}`);
const strategies = ["single_agent", "parallel_fanout", "staged_pipeline", "auto_routed"] as const;

console.log("| Strategy | Accuracy (%) | Avg Tokens / Task | p95 Route Latency (ms) |");
console.log("|---|---|---|---|");
for (const strat of strategies) {
  const res = runReplaySuite(dataset, strat, mode);
  console.log(`| ${res.strategy} | ${res.accuracyRate.toFixed(1)}% | ${res.avgTokens} | ${res.p95RoutingMs} ms |`);
}
console.log("");
console.log(`100-node DAG analysis: ${measureLargeDagRoutingMs(100)} ms`);
console.log(`1000-node DAG analysis: ${measureLargeDagRoutingMs(1000)} ms`);
