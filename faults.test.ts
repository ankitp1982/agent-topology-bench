import assert from "node:assert/strict";
import test from "node:test";
import { scheduleDag } from "./scheduler.ts";
import {
  CyclicTaskGraphError,
  DuplicateNodeError,
  UnknownDependencyError,
  analyzeTopology,
  type TaskNode,
} from "./topology.ts";

test("rejects cyclic dependency graphs", () => {
  const nodes: TaskNode[] = [
    { id: "a", dependsOn: ["b"], estimatedTokens: 500 },
    { id: "b", dependsOn: ["a"], estimatedTokens: 500 },
  ];
  assert.throws(() => analyzeTopology(nodes), CyclicTaskGraphError);
});

test("rejects unknown dependency references", () => {
  const nodes: TaskNode[] = [
    { id: "build", dependsOn: ["missing_spec"], estimatedTokens: 900 },
  ];
  assert.throws(() => analyzeTopology(nodes), UnknownDependencyError);
});

test("rejects duplicate task ids", () => {
  const nodes: TaskNode[] = [
    { id: "lint", dependsOn: [], estimatedTokens: 300 },
    { id: "lint", dependsOn: [], estimatedTokens: 400 },
  ];
  assert.throws(() => analyzeTopology(nodes), DuplicateNodeError);
});

test("rejects empty task graph", () => {
  assert.throws(() => analyzeTopology([]), /cannot be empty/);
});

test("computes critical-path depth on diamond dependency graph", () => {
  const nodes: TaskNode[] = [
    { id: "root", dependsOn: [], estimatedTokens: 600 },
    { id: "branch_a", dependsOn: ["root"], estimatedTokens: 700 },
    { id: "branch_b", dependsOn: ["root"], estimatedTokens: 700 },
    { id: "join", dependsOn: ["branch_a", "branch_b"], estimatedTokens: 800 },
  ];
  const res = analyzeTopology(nodes);
  assert.equal(res.maxDepth, 3);
  assert.equal(res.maxWaveEstimatedTokens, 1400);
  assert.equal(res.totalEstimatedTokens, 2800);
});

test("rejects non-finite token estimates before routing or scheduling", async () => {
  const finite: TaskNode = { id: "known", dependsOn: [], estimatedTokens: 100 };
  const invalidEstimate = { name: "RangeError", message: /bad.*estimatedTokens must be finite/ };
  let calls = 0;
  const execute = async () => ++calls;
  for (const estimatedTokens of [NaN, Infinity, -Infinity]) {
    const nodes = [finite, { id: "bad", dependsOn: [], estimatedTokens }];
    assert.throws(() => analyzeTopology(nodes, { maxWaveTokens: 50 }), invalidEstimate);
    await assert.rejects(() => scheduleDag(nodes, execute), invalidEstimate);
    await assert.rejects(() => scheduleDag(nodes, execute, {
      rateLimit: { capacity: 100, refillPerSecond: 1000 },
      signal: AbortSignal.timeout(100),
    }), invalidEstimate);
  }
  assert.equal(calls, 0);

  const valid = [finite, { id: "zero_cost", dependsOn: [], estimatedTokens: -5 }];
  const topology = analyzeTopology(valid, { maxWaveTokens: 50 });
  assert.equal(topology.topology, "staged_pipeline");
  assert.equal(topology.maxWaveEstimatedTokens, 100);
  assert.equal(topology.totalEstimatedTokens, 100);
  assert.equal((await scheduleDag(valid, execute)).status, "completed");
  assert.equal(calls, 2);
});
