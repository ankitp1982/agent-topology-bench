import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { loadRecordedTraces, runReplaySuite, type RecordedDataset } from "./replay.ts";
import type { RecordedCall } from "./trace_recorder.ts";

const strategies = ["single_agent", "parallel_fanout", "staged_pipeline", "auto_routed"] as const;

function indexCalls(dataset: RecordedDataset): Map<string, RecordedCall> {
  const calls = new Map<string, RecordedCall>();
  for (const run of dataset.runs) {
    if (!run.calls) throw new Error("The recording has no per-call evidence");
    for (const call of run.calls) {
      const key = JSON.stringify([run.scenario, run.strategy, call.id]);
      if (calls.has(key)) throw new Error(`Duplicate call ${key}`);
      calls.set(key, call);
    }
  }
  return calls;
}

function captureInfo(dataset: RecordedDataset, calls: Map<string, RecordedCall>) {
  const capture = dataset.capture;
  const digest = createHash("sha256").update(JSON.stringify(dataset.scenarios)).digest("hex");
  if (!capture || capture.workloadsSha256 !== digest) {
    throw new Error("Capture metadata does not match the workload digest");
  }
  if (!Number.isSafeInteger(capture.maxOutputTokens) || capture.maxOutputTokens < 1 ||
      !Number.isFinite(capture.temperature) || !/^[a-f0-9]{64}$/.test(capture.recorderSha256)) {
    throw new Error("Invalid capture configuration");
  }
  const returned = [...calls.values()].filter(call => call.status === "returned");
  const versions = new Set(returned.map(call => call.modelVersion));
  const version = [...versions][0];
  if (versions.size !== 1 || !version) throw new Error("Expected one reported provider model version per capture");
  return { capture, version };
}

export function compareCaps(left: RecordedDataset, right: RecordedDataset) {
  const leftCalls = indexCalls(left);
  const rightCalls = indexCalls(right);
  const low = captureInfo(left, leftCalls);
  const high = captureInfo(right, rightCalls);
  if (
    left.model !== right.model || low.version !== high.version ||
    low.capture.temperature !== high.capture.temperature ||
    low.capture.workloadsSha256 !== high.capture.workloadsSha256 ||
    low.capture.recorderSha256 !== high.capture.recorderSha256 ||
    low.capture.maxOutputTokens >= high.capture.maxOutputTokens
  ) {
    throw new Error("Expected matching workloads, recorder and model settings at increasing caps");
  }
  let samePrompt = 0;
  let changedPrompt = 0;
  let unpairedCalls = 0;
  const stopChanges = [];
  for (const key of new Set([...leftCalls.keys(), ...rightCalls.keys()])) {
    const a = leftCalls.get(key);
    const b = rightCalls.get(key);
    if (!a || !b) {
      unpairedCalls++;
    } else if (a.inputSha256 !== b.inputSha256) {
      changedPrompt++;
    } else {
      samePrompt++;
      if (a.finishReason !== b.finishReason) {
        const [scenario, strategy, node] = JSON.parse(key);
        stopChanges.push({ scenario, strategy, node, from: a.finishReason ?? null, to: b.finishReason ?? null });
      }
    }
  }

  const metrics = [left, right].map(dataset => {
    const calls = dataset.runs.flatMap(run => run.calls ?? []);
    return {
      cap: dataset.capture!.maxOutputTokens,
      calls: calls.length,
      maxTokenStops: calls.filter(call => call.finishReason === "MAX_TOKENS").length,
      missingStopReasons: calls.filter(call => !call.finishReason).length,
      incompleteRuns: dataset.runs.filter(run => run.status !== "completed").length,
      totalTokens: dataset.runs.reduce((sum, run) => sum + run.totalTokens, 0),
      accuracyPct: Object.fromEntries(strategies.map(strategy => [strategy, runReplaySuite(dataset, strategy).accuracyRate])),
    };
  });
  return { modelVersion: low.version, workloads: left.scenarios.length, samePrompt, changedPrompt, unpairedCalls, stopChanges, metrics };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [low, high, ...extra] = process.argv.slice(2);
  if (!low || !high || extra.length) throw new Error("Usage: node compare_caps.ts LOWER_CAP.json HIGHER_CAP.json");
  console.log(JSON.stringify(compareCaps(loadRecordedTraces(low), loadRecordedTraces(high)), null, 2));
}
