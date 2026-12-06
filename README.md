# agent-topology-bench

Choose an execution topology from a task DAG and replay the choice against recorded runs.

## Try a 27,000-token wave

From a checkout with Node.js 24:

```sh
node examples/wave-budget.ts 20000 27000 32000
```

| Cap | Recommendation |
| --- | --- |
| 20,000 | `staged_pipeline` |
| 27,000 | `parallel_fanout` |
| 32,000 | `parallel_fanout` |

The three tasks in [the example](examples/wave-budget.ts) have no dependencies.
`maxWaveTokens` is an optional routing threshold on estimated tokens in one wave.
Omitting it preserves the original routing. The scheduler has a separate token
bucket for pacing task execution.

## Run the tests and replay

```sh
node --test *.test.ts
node run_experiment.ts
```

## Replay results

`node run_experiment.ts` scores the terminal nodes of the original task graph
in their declared order. `node run_experiment.ts --legacy` uses the terminal
nodes of each strategy's execution graph. Both commands read the same stored
Gemini traces for the nine engineering workloads.

| Strategy | Original scorer | Terminal scorer | Average tokens per task |
| --- | ---: | ---: | ---: |
| single_agent | 7/9 | 7/9 | 350 |
| parallel_fanout | 3/9 | 4/9 | 471 |
| staged_pipeline | 8/9 | 8/9 | 629 |
| auto_routed | 8/9 | 8/9 | 567 |

The fan-out run for `pr_blast_radius_1` had a correct terminal answer alongside
intermediate answers. Scoring every fan-out leaf graded those intermediates as
part of the answer. [PR #10](https://github.com/ankitp1982/agent-topology-bench/pull/10)
keeps the original workload's terminal node IDs as the grading target for
every strategy. The cassette uses planned-node order and replay rejects
ambiguous output counts. New traces record node IDs directly.

```sh
node --test --test-name-pattern="terminal scoring corrects" replay.test.ts
```

## Scope
Keeping `topology.ts`, `scheduler.ts`, `trace_recorder.ts`, and `replay.ts` on Node's built-in test runner avoids `npm install` overhead and keeps startup sub-millisecond.

The analyzer expects the task graph before execution. Re-run it on the remaining graph when new dependencies are discovered.

## License
MIT

## Replay the 256 vs. 512 token-cap comparison

```sh
node compare_caps.ts traces/2026-12-06-cap-256.json traces/2026-12-06-cap-512.json
```

The December 6 captures ran the same nine workloads and recorder at
temperature 0.1 on Gemini 3.5 Flash-Lite. Each cap made 69 provider calls.
The command runs offline, matches calls by workload, strategy and node,
and checks the prompt digests before reporting stop-reason changes.

| Output cap | MAX_TOKENS stops | Single-agent | Fan-out | Pipeline | Auto-routed | Total tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 256 | 6 | 8/9 | 2/9 | 7/9 | 6/9 | 12,913 |
| 512 | 0 | 9/9 | 3/9 | 8/9 | 8/9 | 13,494 |

61 calls had identical prompt digests. Six of those changed from `MAX_TOKENS`
to `STOP`. Eight downstream prompts differed. The higher cap used 4.5% more
total tokens in this pair. An earlier November 30 pair scored 8/9 on auto-routing
at both caps. Keep 256 as the default and test 512 when a workload is truncated.

The published JSON preserves both recordings' outcomes, stops, and usage. It
replaces one synthetic home-directory prefix with `/fixture/home`. Capture
metadata keeps the original workload and raw file hashes, and the per-call
digests refer to the original provider inputs and outputs.

## Record a fresh pair

These commands require a Gemini credential and Node.js 24.

```sh
node trace_recorder.ts capture-256.json 256
node trace_recorder.ts capture-512.json 512
node compare_caps.ts capture-256.json capture-512.json
```
