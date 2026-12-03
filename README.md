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

## Measured Results (9 Recorded `gemini-3.5-flash-lite` Engineering Workloads)
`run_experiment.ts` replays `traces/recorded_runs.json` across 9 software-engineering DAG workloads spanning parallel code/config security audits, hybrid incident triage and PR blast-radius synthesis, and sequential multi-hop auth/cache/deploy traces (`temperature: 0.1`, `maxOutputTokens: 256`, `maxConcurrency: 1` for `single_agent` and `4` for multi-node strategies):

| Strategy | Accuracy (%) | Avg Tokens / Task | p95 Route Latency (ms) |
|---|---|---|---|
| single_agent | 77.8% (7/9) | 350 | < 0.01 ms |
| parallel_fanout | 33.3% (3/9) | 471 | < 0.01 ms |
| staged_pipeline | 88.9% (8/9) | 629 | < 0.01 ms |
| auto_routed | 88.9% (8/9) | 567 | < 0.15 ms |

Large-graph scaling on Apple Silicon (`measureLargeDagRoutingMs` in `run_experiment.ts`):
- 100-node DAG analysis: `0.4208 ms`
- 1000-node DAG analysis: `0.668 ms`

Notes from the replay numbers:
- `auto_routed` matches `staged_pipeline` at `88.9%` (`8/9`) accuracy while averaging `567` tokens per task (`9.9%` fewer tokens than always running `staged_pipeline` at `629` tokens).
- `single_agent` uses the fewest tokens (`350`) but drops to `77.8%` (`7/9`) when bundling multiple code-audit snippets or hops into a single prompt.
- Forced `parallel_fanout` collapses to `33.3%` (`3/9`) because hybrid and sequential traces lose upstream context.
- Pre-flight structural routing (`analyzeTopology`) takes under `0.15 ms` p95 across the 9 recorded workloads.

## Scope
Keeping `topology.ts`, `scheduler.ts`, `trace_recorder.ts`, and `replay.ts` on Node's built-in test runner avoids `npm install` overhead and keeps startup sub-millisecond.

The analyzer expects the task graph before execution. Re-run it on the remaining graph when new dependencies are discovered.

## License
MIT
