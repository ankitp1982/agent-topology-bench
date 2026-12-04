import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createGeminiGenerator, recordAllTraces, recordScenarioRun, type WorkloadScenario } from "./trace_recorder.ts";

const scenario: WorkloadScenario = {
  name: "capture", family: "parallel_independent", expected: "ok",
  nodes: [{ id: "root", prompt: "Report ok", estimatedTokens: 10, dependsOn: [] }],
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

test("records the provider cap, stop reason, usage and output even when a token-capped call returns no text", async t => {
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).generationConfig.maxOutputTokens, 512);
    return Response.json({
      modelVersion: "fixture-version",
      candidates: [{ finishReason: "MAX_TOKENS" }],
      usageMetadata: { promptTokenCount: 7, totalTokenCount: 519 },
    });
  });
  const run = await recordScenarioRun(scenario, "parallel_fanout", createGeminiGenerator("fixture-key", 512));
  assert.equal(run.status, "partial_failure");
  assert.deepEqual(run.calls, [{
    id: "root", inputSha256: hash("Report ok\nEnd with ANSWER: <value>."), outputSha256: hash(""),
    modelVersion: "fixture-version", finishReason: "MAX_TOKENS", promptTokens: 7, completionTokens: 0,
    totalTokens: 519, status: "returned",
  }]);
});

test("leaves an attempted provider failure attributable to its input", async () => {
  const run = await recordScenarioRun(scenario, "parallel_fanout", async () => { throw new Error("timeout"); });
  assert.equal(run.status, "partial_failure");
  assert.deepEqual(run.calls, [{ id: "root", inputSha256: hash("Report ok\nEnd with ANSWER: <value>."), status: "failed" }]);
});

test("captures reproducible workload provenance and refuses to replace data", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "trace-provenance-"));
  try {
    const file = path.join(directory, "capture.json");
    const generate = async () => ({ text: "ANSWER: ok", promptTokens: 3, completionTokens: 2, totalTokens: 5 });
    const capture = await recordAllTraces([scenario], generate, file, 256);
    assert.equal(capture.capture?.workloadsSha256, hash(JSON.stringify([scenario])));
    assert.equal(capture.capture?.maxOutputTokens, 256);
    assert.match(capture.capture?.recorderSha256 ?? "", /^[a-f0-9]{64}$/);
    const bytes = readFileSync(file, "utf8");
    await assert.rejects(recordAllTraces([scenario], generate, file, 512), { code: "EEXIST" });
    assert.equal(readFileSync(file, "utf8"), bytes);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
