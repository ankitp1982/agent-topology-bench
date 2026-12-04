import assert from "node:assert/strict";
import test from "node:test";
import { analyzeTopology, type TaskNode } from "./topology.ts";

test("selects parallel_fanout for independent subtasks", () => {
  const nodes: TaskNode[] = [
    { id: "fetch_docs", dependsOn: [], estimatedTokens: 800 },
    { id: "fetch_issues", dependsOn: [], estimatedTokens: 900 },
    { id: "fetch_prs", dependsOn: [], estimatedTokens: 750 },
  ];
  const res = analyzeTopology(nodes);
  assert.equal(res.topology, "parallel_fanout");
  assert.equal(res.maxDepth, 1);
  assert.equal(res.maxWaveEstimatedTokens, 2450);
});

test("downgrades wide parallel_fanout to staged_pipeline when wave exceeds maxWaveTokens", () => {
  const nodes: TaskNode[] = [
    { id: "audit_auth", dependsOn: [], estimatedTokens: 9000 },
    { id: "audit_billing", dependsOn: [], estimatedTokens: 9500 },
    { id: "audit_webhooks", dependsOn: [], estimatedTokens: 8500 },
  ];
  const res = analyzeTopology(nodes, { maxWaveTokens: 20000 });
  assert.equal(res.topology, "staged_pipeline");
  assert.equal(res.maxWaveEstimatedTokens, 27000);
  for (const maxWaveTokens of [27000, 32000]) {
    assert.equal(analyzeTopology(nodes, { maxWaveTokens }).topology, "parallel_fanout");
  }
  assert.equal(analyzeTopology(nodes).topology, "parallel_fanout");
  for (const maxWaveTokens of [0, -1, 1.5, Infinity, NaN]) {
    assert.throws(() => analyzeTopology(nodes, { maxWaveTokens }), RangeError);
  }
});

test("selects single_agent for tightly coupled sequential chain", () => {
  const nodes: TaskNode[] = [
    { id: "plan", dependsOn: [], estimatedTokens: 1200 },
    { id: "schema", dependsOn: ["plan"], estimatedTokens: 1500 },
    { id: "codegen", dependsOn: ["schema"], estimatedTokens: 2000 },
    { id: "verify", dependsOn: ["codegen"], estimatedTokens: 900 },
  ];
  const res = analyzeTopology(nodes);
  assert.equal(res.topology, "single_agent");
  assert.equal(res.maxDepth, 4);
});

test("analyzes a 150,000-node dependency chain", () => {
  const nodeCount = 150_000;
  const nodes: TaskNode[] = Array.from({ length: nodeCount }, (_, index) => ({
    id: String(index),
    dependsOn: index === 0 ? [] : [String(index - 1)],
    estimatedTokens: index === nodeCount - 1 ? 3 : 1,
  }));

  const result = analyzeTopology(nodes);
  assert.equal(result.topology, "single_agent");
  assert.equal(result.nodeCount, nodeCount);
  assert.equal(result.maxDepth, nodeCount);
  assert.equal(result.totalEstimatedTokens, nodeCount + 2);
  assert.equal(result.maxWaveEstimatedTokens, 3);
});
