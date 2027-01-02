# Empty-body ratio at one call per sample

At one call per sample on Node and Bun, repset compares a case's median with the empty body's. The
limit is 1.51 for a per-call case and 1.42 for a
[shared-state case](../../../../docs/design/README.md#shared-state-and-per-call-case). This set is
the measurement behind that rule.
[Record 11](../../../../docs/design/timing.md#11-a-body-too-close-to-the-empty-body-fails) embeds
its `rules` table, which counts the processes that rule fails and those the ratio of means fails.
The limits themselves were placed at calibrated counts, from
[the decision set](../empty-body-ratio-decision/README.md).

The set measures a count of 1 alone. No empty-body set measures a fixed count above 1, or any fixed
count in a browser.

## What ran

`scripts/design/timing/measure-empty-body-ratio.ts` with `--calls-per-sample 1`, at commit
`5dc0d9d`, with a clean tree and a current `dist/`, on Node v26.15.0 and Bun 1.4.5. Each cell holds
310 accepted rounds. Each round starts one fresh process per runtime for each of 13 bodies of
`scripts/design/timing/empty-body-ratio.bench.ts`: the 12 of the decision set, and `microsecond`, a
shared-state body of about 1 µs. Each process reads its body and the empty body of its kind, both at
one call per sample, without the empty-body check. Each cell's `header.txt` names every start with
its commit and arguments, the machine, and each try's start and end one-minute load.

| Cell        | Machine                                                                           | Load                                                                                                            | Arguments                           |
| ----------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `m2-light`  | Apple M2 Max, Darwin 25.6.0                                                       | lightly loaded: each round waits for a one-minute load under 2.00 and is rejected when it ends at 3.00 or above | `--calls-per-sample 1 --wait-quiet` |
| `m2-load16` | Apple M2 Max, Darwin 25.6.0                                                       | 16 busy workers beside every round, no round rejected                                                           | `--calls-per-sample 1 --load 16`    |
| `runner`    | AMD EPYC 9V45 96-Core Processor, Linux 7.0.0-1024-azure (a GitHub Actions runner) | no busy workers, no quiet wait, no round rejected                                                               | `--calls-per-sample 1`              |

The runner's cell is the `design-evidence-fixed-count-empty-body-probe` artifact of the job
"Empty-body ratio probe at one call per sample" of `.github/workflows/design-evidence.yml`, started
with `fixed-count-probe` checked. The job checks that the runner reports the EPYC 9V45 before it
measures; a job that landed on another CPU stopped there and was started again.

No process failed, so every cell holds 310 readings of every body on each runtime.

`m2-light` holds two starts; the second continued the series with `--resume`. The first ended after
it rejected round 134, because the one-minute load had not fallen under 2.00 when the quiet wait ran
out.

## Rejected rounds

Only `m2-light` rejected rounds. Each of these rounds was accepted on its second try. The readings
of the rejected tries are kept under `m2-light/rejected/`. The table lists each try rejected for its
end load, with its start and end load:

<!-- docs CODE
  src="../../tables/measure-empty-body-ratio-empty-body-ratio-fixed-count-m2-light-rejected.txt"
  lang="text"
-->

```text
# rounds rejected for their end load: each try's start and end one-minute load
round  try  start load  end load
   24    1        1.38      4.38
   66    1        1.79      4.17
  126    1        1.56      6.54
  134    1        1.88      8.72
```

<!-- /docs -->
