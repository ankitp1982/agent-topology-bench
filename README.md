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

## Capture a token-cap comparison

Run both captures against the fixture workloads with the same Gemini credential
and Node.js 24. Each capture requires provider access and writes a new file.

```sh
node trace_recorder.ts capture-256.json 256
node trace_recorder.ts capture-512.json 512
node run_experiment.ts --dataset capture-256.json
node run_experiment.ts --dataset capture-512.json
```

Check that the workload and recorder digests match and both captures report the
same model version. Look at `MAX_TOKENS`, missing stop reasons, and failed runs
before comparing accuracy. Each attempted call records the submitted prompt's
digest. Returned calls include the consumed answer's digest, usage and any
version or finish reason supplied by the provider. A request that fails before
returning remains visible with its input digest and failed status. The checked-in
cassette predates these fields.

On November 30, a single pair of captures on the nine fixture workloads used
Gemini 3.5 Flash-Lite at the same temperature. Each cap made 69 calls.

| Output cap | MAX_TOKENS stops | Auto-routed score | Total tokens |
| ---: | ---: | ---: | ---: |
| 256 | 1 | 8/9 | 12,259 |
| 512 | 0 | 8/9 | 13,084 |

For `pr_blast_radius_1`'s `diff_db` call, the prompt digests were identical and
the reported finish reason changed from `MAX_TOKENS` to `STOP`. Keep 256 as the
baseline and use 512 when investigating truncated responses.
