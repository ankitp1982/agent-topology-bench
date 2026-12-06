import assert from "node:assert/strict";
import test from "node:test";
import { compareCaps } from "./compare_caps.ts";
import { loadRecordedTraces } from "./replay.ts";

const lower = loadRecordedTraces(new URL("./traces/2026-12-06-cap-256.json", import.meta.url));
const higher = loadRecordedTraces(new URL("./traces/2026-12-06-cap-512.json", import.meta.url));

test("paired recordings retain both the routing result and same-prompt stop changes", () => {
  const result = compareCaps(lower, higher);
  assert.equal(result.workloads, 9);
  assert.deepEqual([result.samePrompt, result.changedPrompt, result.unpairedCalls], [61, 8, 0]);
  assert.deepEqual(result.metrics.map(m => [m.calls, m.maxTokenStops, m.incompleteRuns, m.totalTokens]), [
    [69, 6, 0, 12913],
    [69, 0, 0, 13494],
  ]);
  assert.deepEqual(result.metrics.map(m => m.accuracyPct.auto_routed), [66.7, 88.9]);
  assert.equal(result.stopChanges.length, 6);
  assert.ok(result.stopChanges.every(change => change.from === "MAX_TOKENS" && change.to === "STOP"));
});

test("rejects a modified workload, repeated cap, or mismatched provider version", () => {
  const edited = structuredClone(higher);
  edited.scenarios[0]!.expected = "a different answer";
  assert.throws(() => compareCaps(lower, edited), /workload digest/);
  assert.throws(() => compareCaps(lower, lower), /increasing caps/);

  const otherVersion = structuredClone(higher);
  otherVersion.runs[0]!.calls![0]!.modelVersion = "other";
  assert.throws(() => compareCaps(lower, otherVersion), /provider model version/);
});
