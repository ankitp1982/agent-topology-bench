import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scheduleDag } from "./scheduler.ts";
import { type ExecutionTopology, type TaskNode } from "./topology.ts";

export const GEMINI_MODEL = "gemini-3.5-flash-lite";
export interface PromptTaskNode extends TaskNode { prompt: string; }
export interface WorkloadScenario {
  name: string;
  family: "parallel_independent" | "hybrid_pipeline" | "sequential_coupled";
  expected: string;
  nodes: PromptTaskNode[];
}

const TEMPERATURE = 0.1;
const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

export interface RecordedCall {
  id: string;
  inputSha256: string;
  outputSha256?: string;
  modelVersion?: string;
  finishReason?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  status: "returned" | "failed";
}

export interface RecordedRun {
  scenario: string;
  strategy: ExecutionTopology;
  output: string;
  calls?: RecordedCall[];
  nodeOutputs?: Array<{
    id: string;
    output: string;
  }>;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  status: "completed" | "partial_failure" | "cancelled";
  waves: number;
  durationMs: number;
}
export interface RecordedDataset {
  model: string;
  recordedAt: string;
  capture?: {
    temperature: number;
    maxOutputTokens: number;
    workloadsSha256: string;
    recorderSha256: string;
  };
  scenarios: WorkloadScenario[];
  runs: RecordedRun[];
}
export interface ModelResponse {
  text: string;
  modelVersion?: string;
  finishReason?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}
export type ModelGenerateFn = (prompt: string, signal: AbortSignal) => Promise<ModelResponse>;

export function createGeminiGenerator(apiKey = process.env.GEMINI_API_KEY, maxOutputTokens = 256): ModelGenerateFn {
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0) throw new Error("Expected a positive output token cap");
  if (!apiKey) throw new Error("GEMINI_API_KEY is required to record live Gemini traces");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  return async (prompt, signal) => {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      signal,
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: TEMPERATURE, maxOutputTokens } }),
    });
    if (!resp.ok) throw new Error(`Gemini API error ${resp.status}`);
    const data = (await resp.json()) as {
      modelVersion?: string;
      candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };
    const candidate = data.candidates?.[0];
    const text = candidate?.content?.parts?.filter(part => !part.thought).map(part => part.text ?? "").join("").trim() ?? "";
    const { promptTokenCount, candidatesTokenCount, totalTokenCount } = data.usageMetadata ?? {};
    if (promptTokenCount === undefined || totalTokenCount === undefined || (text && candidatesTokenCount === undefined)) {
      throw new Error("Gemini API returned incomplete usage");
    }
    return {
      text, modelVersion: data.modelVersion, finishReason: candidate?.finishReason,
      promptTokens: promptTokenCount, completionTokens: candidatesTokenCount ?? 0, totalTokens: totalTokenCount,
    };
  };
}

export function terminalNodeIds(nodes: readonly TaskNode[]): string[] {
  const dependencies = new Set(nodes.flatMap(node => node.dependsOn));
  return nodes.filter(node => !dependencies.has(node.id)).map(node => node.id);
}

function planNodes(scenario: WorkloadScenario, strategy: ExecutionTopology): PromptTaskNode[] {
  if (strategy === "single_agent") {
    const terminalIds = terminalNodeIds(scenario.nodes).join(", ");
    const prompt = [
      "Solve all steps in order.",
      ...scenario.nodes.map((node, index) => `Step ${index + 1} (${node.id}): ${node.prompt}`),
      `End with ANSWER: <values>, listing the answers for these terminal nodes in order: ${terminalIds}.`,
    ].join("\n");
    return [{ id: `${scenario.name}_single`, dependsOn: [], estimatedTokens: scenario.nodes.reduce((a, n) => a + n.estimatedTokens, 0), prompt }];
  }
  return strategy === "parallel_fanout" ? scenario.nodes.map((n) => ({ ...n, dependsOn: [] })) : scenario.nodes;
}

export async function recordScenarioRun(scenario: WorkloadScenario, strategy: ExecutionTopology, generate: ModelGenerateFn): Promise<RecordedRun> {
  const planned = planNodes(scenario, strategy);
  const byId = new Map(planned.map((n) => [n.id, n]));
  const calls = new Map<string, RecordedCall>();
  let promptTokens = 0, completionTokens = 0, totalTokens = 0;
  const t0 = performance.now();
  const res = await scheduleDag<string>(planned, async (node, ctx) => {
    const up = [...ctx.upstream.entries()].map(([id, v]) => `${id}: ${v}`).join("\n");
    const prompt = up ? `Upstream results:\n${up}\n\nTask: ${byId.get(node.id)!.prompt}\nEnd with ANSWER: <value>.` : `${byId.get(node.id)!.prompt}\nEnd with ANSWER: <value>.`;
    const call: RecordedCall = { id: node.id, inputSha256: sha256(prompt), status: "failed" };
    calls.set(node.id, call);
    const reply = await generate(prompt, ctx.signal);
    const { text, ...usage } = reply;
    Object.assign(call, usage, { outputSha256: sha256(text), status: "returned" });
    promptTokens += reply.promptTokens;
    completionTokens += reply.completionTokens;
    totalTokens += reply.totalTokens;
    if (!text) throw new Error("Gemini API returned empty candidate text");
    return text;
  }, { maxConcurrency: strategy === "single_agent" ? 1 : 4 });
  const nodeOutputs = planned.flatMap(node => {
    const value = res.outcomes.get(node.id)?.value;
    return value === undefined ? [] : [{ id: node.id, output: value }];
  });
  const terminals = new Set(terminalNodeIds(planned));
  const output = nodeOutputs.filter(node => terminals.has(node.id)).map(node => node.output).join(" | ");
  return {
    scenario: scenario.name, strategy, output,
    calls: planned.flatMap(node => calls.get(node.id) ?? []),
    ...(strategy === "single_agent" ? {} : { nodeOutputs }),
    promptTokens, completionTokens, totalTokens, status: res.status,
    waves: res.wavesExecuted, durationMs: Math.round(performance.now() - t0),
  };
}

export async function recordAllTraces(scenarios: WorkloadScenario[], generate: ModelGenerateFn, outPath?: string | URL, maxOutputTokens?: number): Promise<RecordedDataset> {
  const strategies: ExecutionTopology[] = ["single_agent", "parallel_fanout", "staged_pipeline"];
  const runs: RecordedRun[] = [];
  for (const s of scenarios) for (const st of strategies) runs.push(await recordScenarioRun(s, st, generate));
  const dataset: RecordedDataset = { model: GEMINI_MODEL, recordedAt: new Date().toISOString(), scenarios, runs };
  if (maxOutputTokens !== undefined) {
    dataset.capture = {
      temperature: TEMPERATURE, maxOutputTokens, workloadsSha256: sha256(JSON.stringify(scenarios)),
      recorderSha256: sha256(readFileSync(new URL(import.meta.url))),
    };
  }
  if (outPath) writeFileSync(outPath, `${JSON.stringify(dataset, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return dataset;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename;
if (isMain) {
  const [out, cap, ...extra] = process.argv.slice(2);
  const maxOutputTokens = Number(cap);
  if (!out || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0 || extra.length) {
    throw new Error("Usage: node trace_recorder.ts NEW_CAPTURE.json MAX_OUTPUT_TOKENS");
  }
  const fixture = new URL("./traces/recorded_runs.json", import.meta.url);
  const existing = JSON.parse(readFileSync(fixture, "utf8")) as RecordedDataset;
  const generate = createGeminiGenerator(undefined, maxOutputTokens);
  // Reserve the path before any provider calls. A user can inspect and remove an incomplete file.
  writeFileSync(out, "", { flag: "wx" });
  const res = await recordAllTraces(existing.scenarios, generate, undefined, maxOutputTokens);
  writeFileSync(out, `${JSON.stringify(res, null, 2)}\n`, "utf8");
  console.log(`Recorded ${res.runs.length} runs against ${res.model}`);
}
