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

The fan-out run for `pr_blast_radius_1` included intermediate answers alongside
a correct terminal answer. Scoring the original terminal nodes gives it credit.
New traces retain node IDs for each recorded output. The existing cassette
uses planned-node order, and replay rejects records with an ambiguous segment
count. The command also reports local routing time. With nine observations,
its p95 is the largest observed routing time in that run.

## Scope
Keeping `topology.ts`, `scheduler.ts`, `trace_recorder.ts`, and `replay.ts` on Node's built-in test runner avoids `npm install` overhead and keeps startup sub-millisecond.

The analyzer expects the task graph before execution. Re-run it on the remaining graph when new dependencies are discovered.

## License
MIT
