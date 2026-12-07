# Empty-body ratio: the decision set

This is the set the empty-body check's rule was placed from. `empty_body_ratio.py`'s `placement`
table reads its three cells and prints, for shared-state cases and for per-call cases, the threshold
the fixed procedure of the record on the ratio to the empty body picks, or that none separates.

## What ran

`scripts/design/timing/measure-empty-body-ratio.ts` at repset `f6af5ef`, with a clean tree and a
current `dist/`, on Node v26.13.1 and Bun 1.4.4. Each cell holds 310 accepted rounds; each round
runs one fresh process per runtime and per body of
`scripts/design/timing/empty-body-ratio.bench.ts`, 12 bodies, and each process reads its body and
the empty body of its kind without the empty-body check. Each cell's `header.txt` names every start,
its commit and arguments, the machine, and each try's quiet wait and its start and end one-minute
load.

| Cell        | Machine                                                                           | Load                                                                                                            | Arguments      |
| ----------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------- |
| `m2-light`  | Apple M2 Max, Darwin 25.6.0                                                       | lightly loaded: each round waits for a one-minute load under 2.00 and is rejected when it ends at 2.00 or above | `--wait-quiet` |
| `m2-load16` | Apple M2 Max, Darwin 25.6.0                                                       | 16 busy workers beside every round, no round rejected                                                           | `--load 16`    |
| `runner`    | AMD EPYC 9V45 96-Core Processor, Linux 7.0.0-1020-azure (a GitHub Actions runner) | no busy workers, no quiet wait, no round rejected                                                               | none           |

The runner's cell is the `design-evidence-empty-body-probe` artifact of the evidence workflow's
probe job, which checks that the runner reports the EPYC 9V45 before it measures.

One process failed: in `m2-light`, round 322, Node, `roots-4`, calibration discarded three timing
attempts and the next would have needed 9418 calls per sample. Its line keeps the error, and the
cell holds 309 readings of that body on Node.

## Rejected rounds

Only `m2-light` rejected rounds. Each try a round's end load rejected is listed with its start and
end load, after the cell's header; a round rejected on its third try is lost, listed under the tries
of the rounds that were accepted, with the start and end load of each of its tries, and a further
round took its place. The set's header lists each try; the rejected tries' readings are kept outside
the repository.

<!-- docs CODE
  src="../../tables/measure-empty-body-ratio-empty-body-ratio-decision-m2-light-rejected.txt"
  lang="text"
-->

```text
# start 2026-12-03T21:03:25.033Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# round 1, try 1: quiet at 1.68, start load 1.68, end load 2.61
# round 1, try 2: quiet at 1.58, start load 1.58, end load 2.49
# round 1, try 3: quiet at 1.70, start load 1.70, end load 2.17
# round 2, try 1: quiet at 1.60, start load 1.60, end load 2.10
# round 2, try 2: quiet at 1.88, start load 1.88, end load 2.80
# round 2, try 3: quiet at 1.86, start load 1.86, end load 1.93
# round 3, try 1: quiet at 1.93, start load 1.93, end load 2.58
# round 3, try 2: quiet at 1.74, start load 1.74, end load 2.01
# round 3, try 3: quiet at 1.56, start load 1.56, end load 2.05
# round 4, try 1: quiet at 1.99, start load 1.99, end load 2.49
# round 4, try 2: quiet at 1.97, start load 1.97, end load 2.34
# round 4, try 3: quiet at 1.56, start load 1.56, end load 6.92
# round 5, try 1: quiet at 1.43, start load 1.43, end load 2.07
# round 5, try 2: quiet at 1.58, start load 1.58, end load 2.02
# round 5, try 3: quiet at 1.89, start load 1.89, end load 2.21
# round 6, try 1: quiet at 1.65, start load 1.65, end load 1.97
# round 7, try 1: quiet at 1.97, start load 1.97, end load 4.17
# start 2026-12-03T22:45:34.078Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# round 7, try 2: quiet at 1.93, start load 1.93, end load 2.04
# round 7, try 3: quiet at 1.86, start load 1.86, end load 2.63
# round 8, try 1: quiet at 1.68, start load 1.68, end load 2.36
# round 8, try 2: quiet at 1.85, start load 1.85, end load 2.62
# round 8, try 3: quiet at 1.77, start load 1.77, end load 3.08
# round 9, try 1: quiet at 1.76, start load 1.76, end load 1.84
# round 10, try 1: quiet at 1.84, start load 1.84, end load 2.18
# round 10, try 2: quiet at 1.68, start load 1.68, end load 2.01
# round 10, try 3: quiet at 1.69, start load 1.69, end load 2.11
# round 11, try 1: quiet at 1.67, start load 1.67, end load 2.60
# round 11, try 2: quiet at 1.90, start load 1.90, end load 1.99
# round 12, try 1: quiet at 1.99, start load 1.99, end load 2.93
# round 12, try 2: quiet at 1.70, start load 1.70, end load 1.98
# round 13, try 1: quiet at 1.98, start load 1.98, end load 1.72
# round 14, try 1: quiet at 1.72, start load 1.72, end load 2.09
# round 14, try 2: quiet at 1.88, start load 1.88, end load 2.38
# round 14, try 3: quiet at 1.82, start load 1.82, end load 1.97
# round 15, try 1: quiet at 1.97, start load 1.97, end load 2.54
# round 15, try 2: quiet at 1.95, start load 1.95, end load 2.53
# round 15, try 3: quiet at 1.96, start load 1.96, end load 1.92
# round 16, try 1: quiet at 1.92, start load 1.92, end load 2.22
# round 16, try 2: quiet at 1.94, start load 1.94, end load 2.13
# round 16, try 3: quiet at 1.85, start load 1.85, end load 2.62
# round 17, try 1: quiet at 1.87, start load 1.87, end load 2.12
# round 17, try 2: quiet at 1.71, start load 1.71, end load 1.92
# round 18, try 1: quiet at 1.92, start load 1.92, end load 2.55
# round 18, try 2: quiet at 1.83, start load 1.83, end load 1.84
# round 19, try 1: quiet at 1.84, start load 1.84, end load 2.56
# round 19, try 2: quiet at 1.69, start load 1.69, end load 2.22
# round 19, try 3: quiet at 1.76, start load 1.76, end load 2.56
# round 20, try 1: quiet at 1.81, start load 1.81, end load 1.59
# round 21, try 1: quiet at 1.59, start load 1.59, end load 2.94
# round 21, try 2: quiet at 1.58, start load 1.58, end load 1.97
# round 22, try 1: quiet at 1.97, start load 1.97, end load 2.28
# round 22, try 2: quiet at 1.61, start load 1.61, end load 2.06
# round 22, try 3: quiet at 1.89, start load 1.89, end load 1.95
# round 23, try 1: quiet at 1.95, start load 1.95, end load 2.13
# round 23, try 2: quiet at 1.76, start load 1.76, end load 2.19
# round 23, try 3: quiet at 1.96, start load 1.96, end load 2.12
# round 24, try 1: quiet at 1.89, start load 1.89, end load 2.76
# round 24, try 2: quiet at 1.82, start load 1.82, end load 2.39
# round 24, try 3: quiet at 1.97, start load 1.97, end load 2.68
# round 25, try 1: quiet at 1.81, start load 1.81, end load 2.96
# round 25, try 2: quiet at 1.77, start load 1.77, end load 1.82
# round 26, try 1: quiet at 1.82, start load 1.82, end load 1.76
# round 27, try 1: quiet at 1.76, start load 1.76, end load 1.70
# round 28, try 1: quiet at 1.70, start load 1.70, end load 1.81
# round 29, try 1: quiet at 1.81, start load 1.81, end load 1.96
# round 30, try 1: quiet at 1.96, start load 1.96, end load 2.00
# round 30, try 2: quiet at 1.40, start load 1.40, end load 1.56
# round 31, try 1: quiet at 1.56, start load 1.56, end load 1.58
# round 32, try 1: quiet at 1.58, start load 1.58, end load 2.70
# round 32, try 2: quiet at 1.68, start load 1.68, end load 1.87
# round 33, try 1: quiet at 1.87, start load 1.87, end load 2.71
# round 33, try 2: quiet at 1.69, start load 1.69, end load 2.80
# round 33, try 3: quiet at 1.78, start load 1.78, end load 2.11
# round 34, try 1: quiet at 1.86, start load 1.86, end load 2.30
# round 34, try 2: quiet at 1.99, start load 1.99, end load 2.21
# round 34, try 3: quiet at 1.95, start load 1.95, end load 2.22
# round 35, try 1: quiet at 1.88, start load 1.88, end load 1.91
# round 36, try 1: quiet at 1.91, start load 1.91, end load 2.12
# round 36, try 2: quiet at 1.67, start load 1.67, end load 2.16
# round 36, try 3: quiet at 1.96, start load 1.96, end load 2.42
# round 37, try 1: quiet at 1.81, start load 1.81, end load 1.56
# round 38, try 1: quiet at 1.56, start load 1.56, end load 2.78
# round 38, try 2: quiet at 1.88, start load 1.88, end load 1.90
# round 39, try 1: quiet at 1.90, start load 1.90, end load 1.63
# round 40, try 1: quiet at 1.63, start load 1.63, end load 2.55
# round 40, try 2: quiet at 1.92, start load 1.92, end load 2.81
# round 40, try 3: quiet at 1.92, start load 1.92, end load 1.78
# round 41, try 1: quiet at 1.78, start load 1.78, end load 2.26
# round 41, try 2: quiet at 1.80, start load 1.80, end load 1.85
# round 42, try 1: quiet at 1.85, start load 1.85, end load 2.24
# round 42, try 2: quiet at 1.62, start load 1.62, end load 1.48
# round 43, try 1: quiet at 1.48, start load 1.48, end load 1.73
# round 44, try 1: quiet at 1.73, start load 1.73, end load 2.83
# round 44, try 2: quiet at 1.99, start load 1.99, end load 3.51
# round 44, try 3: quiet at 1.75, start load 1.75, end load 2.61
# round 45, try 1: quiet at 1.93, start load 1.93, end load 1.92
# round 46, try 1: quiet at 1.92, start load 1.92, end load 1.73
# round 47, try 1: quiet at 1.73, start load 1.73, end load 1.66
# round 48, try 1: quiet at 1.66, start load 1.66, end load 2.05
# round 48, try 2: quiet at 1.94, start load 1.94, end load 2.46
# round 48, try 3: quiet at 1.90, start load 1.90, end load 2.02
# round 49, try 1: quiet at 1.83, start load 1.83, end load 2.29
# round 49, try 2: quiet at 1.94, start load 1.94, end load 2.22
# round 49, try 3: quiet at 1.91, start load 1.91, end load 1.70
# round 50, try 1: quiet at 1.70, start load 1.70, end load 1.63
# round 51, try 1: quiet at 1.63, start load 1.63, end load 2.18
# round 51, try 2: quiet at 1.68, start load 1.68, end load 1.92
# round 52, try 1: quiet at 1.92, start load 1.92, end load 2.23
# round 52, try 2: quiet at 1.68, start load 1.68, end load 2.09
# round 52, try 3: quiet at 2.00, start load 2.00, end load 3.14
# round 53, try 1: quiet at 1.96, start load 1.96, end load 2.04
# round 53, try 2: quiet at 1.55, start load 1.55, end load 1.86
# round 54, try 1: quiet at 1.86, start load 1.86, end load 1.63
# round 55, try 1: quiet at 1.63, start load 1.63, end load 1.98
# round 56, try 1: quiet at 1.98, start load 1.98, end load 2.44
# round 56, try 2: quiet at 1.86, start load 1.86, end load 2.69
# round 56, try 3: quiet at 1.97, start load 1.97, end load 2.01
# round 57, try 1: quiet at 1.93, start load 1.93, end load 2.24
# round 57, try 2: quiet at 1.65, start load 1.65, end load 2.22
# round 57, try 3: quiet at 1.91, start load 1.91, end load 2.00
# round 58, try 1: quiet at 2.00, start load 2.00, end load 1.83
# round 59, try 1: quiet at 1.83, start load 1.83, end load 2.24
# round 59, try 2: quiet at 1.79, start load 1.79, end load 1.89
# round 60, try 1: quiet at 1.89, start load 1.89, end load 2.30
# round 60, try 2: quiet at 1.51, start load 1.51, end load 1.34
# round 61, try 1: quiet at 1.34, start load 1.34, end load 1.63
# round 62, try 1: quiet at 1.63, start load 1.63, end load 1.98
# round 63, try 1: quiet at 1.98, start load 1.98, end load 2.45
# round 63, try 2: quiet at 1.40, start load 1.40, end load 2.59
# round 63, try 3: quiet at 1.50, start load 1.50, end load 2.11
# round 64, try 1: quiet at 1.83, start load 1.83, end load 1.78
# round 65, try 1: quiet at 1.78, start load 1.78, end load 2.50
# round 65, try 2: quiet at 1.93, start load 1.93, end load 2.67
# round 65, try 3: quiet at 1.72, start load 1.72, end load 2.02
# round 66, try 1: quiet at 1.96, start load 1.96, end load 2.32
# round 66, try 2: quiet at 1.94, start load 1.94, end load 1.69
# round 67, try 1: quiet at 1.69, start load 1.69, end load 2.18
# round 67, try 2: quiet at 1.79, start load 1.79, end load 2.37
# round 67, try 3: quiet at 1.60, start load 1.60, end load 2.49
# round 68, try 1: quiet at 1.69, start load 1.69, end load 1.55
# round 69, try 1: quiet at 1.55, start load 1.55, end load 1.49
# round 70, try 1: quiet at 1.49, start load 1.49, end load 2.28
# round 70, try 2: quiet at 1.97, start load 1.97, end load 4.08
# round 70, try 3: quiet at 1.51, start load 1.51, end load 2.34
# round 71, try 1: quiet at 1.98, start load 1.98, end load 2.09
# round 71, try 2: quiet at 1.66, start load 1.66, end load 2.13
# round 71, try 3: quiet at 1.78, start load 1.78, end load 2.07
# round 72, try 1: quiet at 1.82, start load 1.82, end load 2.05
# round 72, try 2: quiet at 1.58, start load 1.58, end load 2.07
# round 72, try 3: quiet at 1.61, start load 1.61, end load 1.67
# round 73, try 1: quiet at 1.67, start load 1.67, end load 1.83
# round 74, try 1: quiet at 1.83, start load 1.83, end load 4.03
# round 74, try 2: quiet at 1.75, start load 1.75, end load 1.93
# round 75, try 1: quiet at 1.93, start load 1.93, end load 2.16
# round 75, try 2: quiet at 1.71, start load 1.71, end load 1.69
# round 76, try 1: quiet at 1.69, start load 1.69, end load 1.63
# round 77, try 1: quiet at 1.63, start load 1.63, end load 1.91
# round 78, try 1: quiet at 1.91, start load 1.91, end load 2.01
# round 78, try 2: quiet at 1.51, start load 1.51, end load 2.03
# round 78, try 3: quiet at 1.85, start load 1.85, end load 2.52
# round 79, try 1: quiet at 1.78, start load 1.78, end load 2.23
# round 79, try 2: quiet at 2.00, start load 2.00, end load 1.87
# round 80, try 1: quiet at 1.87, start load 1.87, end load 2.20
# round 80, try 2: quiet at 1.94, start load 1.94, end load 1.93
# round 81, try 1: quiet at 1.93, start load 1.93, end load 1.59
# round 82, try 1: quiet at 1.59, start load 1.59, end load 1.41
# round 83, try 1: quiet at 1.41, start load 1.41, end load 4.09
# round 83, try 2: quiet at 1.99, start load 1.99, end load 2.91
# round 83, try 3: quiet at 1.79, start load 1.79, end load 2.24
# round 84, try 1: quiet at 1.85, start load 1.85, end load 3.12
# round 84, try 2: quiet at 1.99, start load 1.99, end load 2.08
# round 84, try 3: quiet at 1.73, start load 1.73, end load 2.09
# round 85, try 1: quiet at 1.98, start load 1.98, end load 1.68
# round 86, try 1: quiet at 1.68, start load 1.68, end load 2.01
# round 86, try 2: quiet at 1.53, start load 1.53, end load 2.42
# round 86, try 3: quiet at 1.85, start load 1.85, end load 1.88
# round 87, try 1: quiet at 1.88, start load 1.88, end load 2.60
# round 87, try 2: quiet at 1.81, start load 1.81, end load 2.74
# round 87, try 3: quiet at 1.74, start load 1.74, end load 2.44
# round 88, try 1: quiet at 1.65, start load 1.65, end load 2.56
# round 88, try 2: quiet at 1.88, start load 1.88, end load 2.06
# round 88, try 3: quiet at 1.88, start load 1.88, end load 2.25
# round 89, try 1: quiet at 1.36, start load 1.36, end load 2.19
# round 89, try 2: quiet at 1.79, start load 1.79, end load 2.07
# round 89, try 3: quiet at 1.72, start load 1.72, end load 1.86
# round 90, try 1: quiet at 1.86, start load 1.86, end load 2.32
# round 90, try 2: quiet at 1.76, start load 1.76, end load 1.89
# round 91, try 1: quiet at 1.89, start load 1.89, end load 2.41
# round 91, try 2: quiet at 1.71, start load 1.71, end load 1.51
# round 92, try 1: quiet at 1.51, start load 1.51, end load 1.76
# round 93, try 1: quiet at 1.76, start load 1.76, end load 2.11
# round 93, try 2: quiet at 1.70, start load 1.70, end load 1.96
# round 94, try 1: quiet at 1.96, start load 1.96, end load 2.59
# round 94, try 2: quiet at 1.99, start load 1.99, end load 1.88
# round 95, try 1: quiet at 1.88, start load 1.88, end load 2.08
# round 95, try 2: quiet at 1.71, start load 1.71, end load 1.91
# round 96, try 1: quiet at 1.91, start load 1.91, end load 1.66
# round 97, try 1: quiet at 1.66, start load 1.66, end load 1.73
# round 98, try 1: quiet at 1.73, start load 1.73, end load 2.65
# round 98, try 2: quiet at 1.97, start load 1.97, end load 1.73
# round 99, try 1: quiet at 1.73, start load 1.73, end load 1.92
# round 100, try 1: quiet at 1.92, start load 1.92, end load 1.80
# round 101, try 1: quiet at 1.80, start load 1.80, end load 1.61
# round 102, try 1: quiet at 1.61, start load 1.61, end load 1.80
# round 103, try 1: quiet at 1.80, start load 1.80, end load 2.69
# round 103, try 2: quiet at 1.96, start load 1.96, end load 2.81
# round 103, try 3: quiet at 1.60, start load 1.60, end load 2.25
# round 104, try 1: quiet at 1.42, start load 1.42, end load 1.45
# round 105, try 1: quiet at 1.45, start load 1.45, end load 2.20
# round 105, try 2: quiet at 1.98, start load 1.98, end load 2.29
# round 105, try 3: quiet at 1.97, start load 1.97, end load 2.00
# round 106, try 1: quiet at 1.85, start load 1.85, end load 2.50
# round 106, try 2: quiet at 1.67, start load 1.67, end load 2.16
# round 106, try 3: quiet at 1.67, start load 1.67, end load 1.70
# round 107, try 1: quiet at 1.70, start load 1.70, end load 2.67
# round 107, try 2: quiet at 1.80, start load 1.80, end load 1.83
# round 108, try 1: quiet at 1.83, start load 1.83, end load 2.21
# round 108, try 2: quiet at 1.52, start load 1.52, end load 2.46
# round 108, try 3: quiet at 1.80, start load 1.80, end load 2.39
# round 109, try 1: quiet at 1.92, start load 1.92, end load 2.15
# round 109, try 2: quiet at 1.69, start load 1.69, end load 1.86
# round 110, try 1: quiet at 1.86, start load 1.86, end load 2.44
# round 110, try 2: quiet at 1.93, start load 1.93, end load 2.32
# round 110, try 3: quiet at 1.95, start load 1.95, end load 1.75
# round 111, try 1: quiet at 1.75, start load 1.75, end load 1.64
# round 112, try 1: quiet at 1.64, start load 1.64, end load 1.89
# round 113, try 1: quiet at 1.89, start load 1.89, end load 2.19
# round 113, try 2: quiet at 1.64, start load 1.64, end load 1.75
# round 114, try 1: quiet at 1.75, start load 1.75, end load 2.12
# round 114, try 2: quiet at 1.95, start load 1.95, end load 2.72
# round 114, try 3: quiet at 1.92, start load 1.92, end load 1.67
# round 115, try 1: quiet at 1.67, start load 1.67, end load 2.29
# round 115, try 2: quiet at 1.61, start load 1.61, end load 1.74
# round 116, try 1: quiet at 1.74, start load 1.74, end load 2.03
# round 116, try 2: quiet at 1.92, start load 1.92, end load 1.75
# round 117, try 1: quiet at 1.75, start load 1.75, end load 2.09
# round 117, try 2: quiet at 1.56, start load 1.56, end load 1.98
# round 118, try 1: quiet at 1.98, start load 1.98, end load 2.15
# round 118, try 2: quiet at 1.95, start load 1.95, end load 1.77
# round 119, try 1: quiet at 1.77, start load 1.77, end load 1.90
# round 120, try 1: quiet at 1.90, start load 1.90, end load 2.00
# round 120, try 2: quiet at 1.59, start load 1.59, end load 1.65
# round 121, try 1: quiet at 1.65, start load 1.65, end load 2.25
# round 121, try 2: quiet at 1.91, start load 1.91, end load 1.95
# round 122, try 1: quiet at 1.95, start load 1.95, end load 1.72
# round 123, try 1: quiet at 1.72, start load 1.72, end load 2.15
# round 123, try 2: quiet at 1.87, start load 1.87, end load 2.43
# round 123, try 3: quiet at 1.82, start load 1.82, end load 1.91
# round 124, try 1: quiet at 1.91, start load 1.91, end load 1.95
# round 125, try 1: quiet at 1.95, start load 1.95, end load 2.45
# round 125, try 2: quiet at 1.88, start load 1.88, end load 2.48
# round 125, try 3: quiet at 2.00, start load 2.00, end load 3.11
# round 126, try 1: quiet at 2.00, start load 2.00, end load 1.93
# round 127, try 1: quiet at 1.93, start load 1.93, end load 2.19
# round 127, try 2: quiet at 1.63, start load 1.63, end load 1.86
# round 128, try 1: quiet at 1.86, start load 1.86, end load 1.67
# round 129, try 1: quiet at 1.67, start load 1.67, end load 2.07
# round 129, try 2: quiet at 1.59, start load 1.59, end load 1.68
# round 130, try 1: quiet at 1.68, start load 1.68, end load 1.90
# round 131, try 1: quiet at 1.90, start load 1.90, end load 2.35
# round 131, try 2: quiet at 1.91, start load 1.91, end load 2.06
# round 131, try 3: quiet at 1.74, start load 1.74, end load 2.45
# round 132, try 1: quiet at 1.77, start load 1.77, end load 2.05
# round 132, try 2: quiet at 1.95, start load 1.95, end load 2.30
# round 132, try 3: quiet at 1.93, start load 1.93, end load 1.88
# round 133, try 1: quiet at 1.88, start load 1.88, end load 1.93
# round 134, try 1: quiet at 1.93, start load 1.93, end load 2.17
# round 134, try 2: quiet at 1.79, start load 1.79, end load 1.76
# round 135, try 1: quiet at 1.76, start load 1.76, end load 2.21
# round 135, try 2: quiet at 1.91, start load 1.91, end load 2.33
# round 135, try 3: quiet at 1.98, start load 1.98, end load 1.83
# round 136, try 1: quiet at 1.83, start load 1.83, end load 1.83
# round 137, try 1: quiet at 1.83, start load 1.83, end load 2.00
# round 137, try 2: quiet at 1.70, start load 1.70, end load 1.60
# round 138, try 1: quiet at 1.60, start load 1.60, end load 1.77
# round 139, try 1: quiet at 1.77, start load 1.77, end load 4.69
# round 139, try 2: quiet at 1.91, start load 1.91, end load 2.54
# round 139, try 3: quiet at 1.92, start load 1.92, end load 2.04
# round 140, try 1: quiet at 1.99, start load 1.99, end load 2.27
# round 140, try 2: quiet at 1.91, start load 1.91, end load 2.45
# round 140, try 3: quiet at 1.83, start load 1.83, end load 2.80
# round 141, try 1: quiet at 1.59, start load 1.59, end load 1.77
# round 142, try 1: quiet at 1.77, start load 1.77, end load 1.88
# round 143, try 1: quiet at 1.88, start load 1.88, end load 2.33
# round 143, try 2: quiet at 1.83, start load 1.83, end load 1.95
# round 144, try 1: quiet at 1.95, start load 1.95, end load 2.19
# round 144, try 2: quiet at 1.89, start load 1.89, end load 2.69
# round 144, try 3: quiet at 1.72, start load 1.72, end load 2.32
# round 145, try 1: quiet at 1.76, start load 1.76, end load 1.87
# round 146, try 1: quiet at 1.87, start load 1.87, end load 1.89
# round 147, try 1: quiet at 1.89, start load 1.89, end load 1.85
# round 148, try 1: quiet at 1.85, start load 1.85, end load 1.75
# round 149, try 1: quiet at 1.75, start load 1.75, end load 1.99
# round 150, try 1: quiet at 1.99, start load 1.99, end load 3.07
# round 150, try 2: quiet at 1.86, start load 1.86, end load 2.08
# round 150, try 3: quiet at 2.00, start load 2.00, end load 2.40
# round 151, try 1: quiet at 1.93, start load 1.93, end load 2.54
# round 151, try 2: quiet at 1.98, start load 1.98, end load 2.21
# round 151, try 3: quiet at 1.71, start load 1.71, end load 1.46
# round 152, try 1: quiet at 1.46, start load 1.46, end load 1.70
# round 153, try 1: quiet at 1.70, start load 1.70, end load 2.46
# round 153, try 2: quiet at 2.00, start load 2.00, end load 2.47
# round 153, try 3: quiet at 1.84, start load 1.84, end load 1.89
# round 154, try 1: quiet at 1.89, start load 1.89, end load 1.81
# round 155, try 1: quiet at 1.81, start load 1.81, end load 2.06
# round 155, try 2: quiet at 1.92, start load 1.92, end load 1.87
# round 156, try 1: quiet at 1.87, start load 1.87, end load 2.10
# round 156, try 2: quiet at 1.92, start load 1.92, end load 2.47
# round 156, try 3: quiet at 1.68, start load 1.68, end load 2.35
# round 157, try 1: quiet at 1.94, start load 1.94, end load 1.93
# round 158, try 1: quiet at 1.93, start load 1.93, end load 2.27
# round 158, try 2: quiet at 1.83, start load 1.83, end load 1.85
# round 159, try 1: quiet at 1.85, start load 1.85, end load 1.86
# round 160, try 1: quiet at 1.86, start load 1.86, end load 2.03
# round 160, try 2: quiet at 1.97, start load 1.97, end load 2.00
# round 161, try 1: quiet at 2.00, start load 2.00, end load 4.31
# round 161, try 2: quiet at 1.81, start load 1.81, end load 1.73
# round 162, try 1: quiet at 1.73, start load 1.73, end load 1.74
# round 163, try 1: quiet at 1.74, start load 1.74, end load 2.30
# round 163, try 2: quiet at 1.73, start load 1.73, end load 1.80
# round 164, try 1: quiet at 1.80, start load 1.80, end load 2.11
# round 164, try 2: quiet at 1.90, start load 1.90, end load 2.42
# round 164, try 3: quiet at 1.76, start load 1.76, end load 2.50
# round 165, try 1: quiet at 1.93, start load 1.93, end load 2.29
# round 165, try 2: quiet at 1.94, start load 1.94, end load 2.24
# round 165, try 3: quiet at 1.87, start load 1.87, end load 2.26
# round 166, try 1: quiet at 1.92, start load 1.92, end load 1.86
# round 167, try 1: quiet at 1.86, start load 1.86, end load 4.73
# round 167, try 2: quiet at 1.67, start load 1.67, end load 1.94
# round 168, try 1: quiet at 1.94, start load 1.94, end load 2.32
# round 168, try 2: quiet at 1.81, start load 1.81, end load 2.49
# round 168, try 3: quiet at 1.76, start load 1.76, end load 1.60
# round 169, try 1: quiet at 1.60, start load 1.60, end load 2.32
# round 169, try 2: quiet at 1.85, start load 1.85, end load 1.81
# round 170, try 1: quiet at 1.81, start load 1.81, end load 1.92
# round 171, try 1: quiet at 1.92, start load 1.92, end load 1.95
# round 172, try 1: quiet at 1.95, start load 1.95, end load 2.14
# round 172, try 2: quiet at 1.79, start load 1.79, end load 1.94
# round 173, try 1: quiet at 1.94, start load 1.94, end load 1.71
# round 174, try 1: quiet at 1.71, start load 1.71, end load 2.17
# round 174, try 2: quiet at 1.95, start load 1.95, end load 2.87
# round 174, try 3: quiet at 1.70, start load 1.70, end load 1.67
# round 175, try 1: quiet at 1.67, start load 1.67, end load 2.19
# round 175, try 2: quiet at 1.99, start load 1.99, end load 2.10
# round 175, try 3: quiet at 1.80, start load 1.80, end load 2.63
# round 176, try 1: quiet at 1.47, start load 1.47, end load 1.87
# round 177, try 1: quiet at 1.87, start load 1.87, end load 1.93
# round 178, try 1: quiet at 1.93, start load 1.93, end load 2.25
# round 178, try 2: quiet at 1.93, start load 1.93, end load 1.76
# round 179, try 1: quiet at 1.76, start load 1.76, end load 2.39
# round 179, try 2: quiet at 1.98, start load 1.98, end load 1.75
# round 180, try 1: quiet at 1.75, start load 1.75, end load 1.90
# round 181, try 1: quiet at 1.90, start load 1.90, end load 1.80
# round 182, try 1: quiet at 1.80, start load 1.80, end load 2.94
# round 182, try 2: quiet at 1.58, start load 1.58, end load 2.28
# round 182, try 3: quiet at 1.98, start load 1.98, end load 2.25
# round 183, try 1: quiet at 1.81, start load 1.81, end load 3.16
# round 183, try 2: quiet at 1.74, start load 1.74, end load 1.81
# round 184, try 1: quiet at 1.81, start load 1.81, end load 2.62
# round 184, try 2: quiet at 1.51, start load 1.51, end load 1.53
# round 185, try 1: quiet at 1.53, start load 1.53, end load 1.88
# round 186, try 1: quiet at 1.88, start load 1.88, end load 1.70
# round 187, try 1: quiet at 1.70, start load 1.70, end load 2.78
# round 187, try 2: quiet at 1.66, start load 1.66, end load 2.14
# round 187, try 3: quiet at 1.51, start load 1.51, end load 2.07
# round 188, try 1: quiet at 1.82, start load 1.82, end load 1.84
# round 189, try 1: quiet at 1.84, start load 1.84, end load 1.71
# round 190, try 1: quiet at 1.71, start load 1.71, end load 1.93
# round 191, try 1: quiet at 1.93, start load 1.93, end load 2.50
# round 191, try 2: quiet at 1.79, start load 1.79, end load 1.91
# round 192, try 1: quiet at 1.91, start load 1.91, end load 1.98
# round 193, try 1: quiet at 1.98, start load 1.98, end load 2.42
# round 193, try 2: quiet at 1.66, start load 1.66, end load 2.37
# round 193, try 3: quiet at 1.85, start load 1.85, end load 1.94
# round 194, try 1: quiet at 1.94, start load 1.94, end load 1.61
# round 195, try 1: quiet at 1.61, start load 1.61, end load 1.74
# round 196, try 1: quiet at 1.74, start load 1.74, end load 2.52
# round 196, try 2: quiet at 1.91, start load 1.91, end load 1.67
# round 197, try 1: quiet at 1.67, start load 1.67, end load 1.47
# round 198, try 1: quiet at 1.47, start load 1.47, end load 2.32
# round 198, try 2: quiet at 1.78, start load 1.78, end load 1.97
# round 199, try 1: quiet at 1.97, start load 1.97, end load 2.37
# round 199, try 2: quiet at 1.95, start load 1.95, end load 2.08
# round 199, try 3: quiet at 1.99, start load 1.99, end load 1.57
# round 200, try 1: quiet at 1.57, start load 1.57, end load 1.89
# round 201, try 1: quiet at 1.89, start load 1.89, end load 3.26
# round 201, try 2: quiet at 1.62, start load 1.62, end load 2.21
# round 201, try 3: quiet at 1.90, start load 1.90, end load 1.99
# round 202, try 1: quiet at 1.99, start load 1.99, end load 2.21
# round 202, try 2: quiet at 1.98, start load 1.98, end load 2.51
# round 202, try 3: quiet at 1.89, start load 1.89, end load 2.48
# round 203, try 1: quiet at 1.85, start load 1.85, end load 1.77
# round 204, try 1: quiet at 1.77, start load 1.77, end load 2.00
# round 205, try 1: quiet at 2.00, start load 2.00, end load 2.36
# round 205, try 2: quiet at 1.99, start load 1.99, end load 2.29
# round 205, try 3: quiet at 1.89, start load 1.89, end load 1.71
# round 206, try 1: quiet at 1.71, start load 1.71, end load 1.58
# round 207, try 1: quiet at 1.58, start load 1.58, end load 2.07
# round 207, try 2: quiet at 1.87, start load 1.87, end load 1.84
# round 208, try 1: quiet at 1.84, start load 1.84, end load 2.44
# round 208, try 2: quiet at 1.76, start load 1.76, end load 2.31
# round 208, try 3: quiet at 1.98, start load 1.98, end load 2.00
# round 209, try 1: quiet at 1.98, start load 1.98, end load 2.45
# round 209, try 2: quiet at 1.65, start load 1.65, end load 1.55
# round 210, try 1: quiet at 1.55, start load 1.55, end load 1.84
# round 211, try 1: quiet at 1.84, start load 1.84, end load 1.98
# round 212, try 1: quiet at 1.98, start load 1.98, end load 2.67
# round 212, try 2: quiet at 1.62, start load 1.62, end load 1.64
# round 213, try 1: quiet at 1.64, start load 1.64, end load 1.73
# round 214, try 1: quiet at 1.73, start load 1.73, end load 2.60
# round 214, try 2: quiet at 1.98, start load 1.98, end load 2.29
# round 214, try 3: quiet at 1.86, start load 1.86, end load 2.15
# round 215, try 1: quiet at 1.75, start load 1.75, end load 2.11
# round 215, try 2: quiet at 1.79, start load 1.79, end load 2.01
# round 215, try 3: quiet at 1.71, start load 1.71, end load 4.25
# round 216, try 1: quiet at 1.65, start load 1.65, end load 2.04
# round 216, try 2: quiet at 1.68, start load 1.68, end load 2.13
# round 216, try 3: quiet at 1.98, start load 1.98, end load 3.09
# round 217, try 1: quiet at 1.85, start load 1.85, end load 2.10
# round 217, try 2: quiet at 1.81, start load 1.81, end load 1.77
# round 218, try 1: quiet at 1.77, start load 1.77, end load 2.13
# round 218, try 2: quiet at 1.84, start load 1.84, end load 2.08
# round 218, try 3: quiet at 1.86, start load 1.86, end load 2.53
# round 219, try 1: quiet at 1.82, start load 1.82, end load 2.25
# round 219, try 2: quiet at 1.87, start load 1.87, end load 2.16
# round 219, try 3: quiet at 1.82, start load 1.82, end load 1.74
# round 220, try 1: quiet at 1.74, start load 1.74, end load 2.21
# round 220, try 2: quiet at 1.72, start load 1.72, end load 1.75
# round 221, try 1: quiet at 1.75, start load 1.75, end load 1.79
# round 222, try 1: quiet at 1.79, start load 1.79, end load 2.74
# round 222, try 2: quiet at 1.96, start load 1.96, end load 2.19
# round 222, try 3: quiet at 1.63, start load 1.63, end load 2.10
# round 223, try 1: quiet at 1.53, start load 1.53, end load 1.92
# round 224, try 1: quiet at 1.92, start load 1.92, end load 2.28
# round 224, try 2: quiet at 1.73, start load 1.73, end load 2.02
# round 224, try 3: quiet at 1.94, start load 1.94, end load 2.17
# round 225, try 1: quiet at 1.74, start load 1.74, end load 2.06
# round 225, try 2: quiet at 1.67, start load 1.67, end load 2.54
# round 225, try 3: quiet at 1.81, start load 1.81, end load 1.60
# round 226, try 1: quiet at 1.60, start load 1.60, end load 1.66
# round 227, try 1: quiet at 1.66, start load 1.66, end load 2.49
# round 227, try 2: quiet at 1.41, start load 1.41, end load 1.70
# round 228, try 1: quiet at 1.70, start load 1.70, end load 2.02
# round 228, try 2: quiet at 1.70, start load 1.70, end load 2.43
# round 228, try 3: quiet at 1.79, start load 1.79, end load 2.45
# round 229, try 1: quiet at 1.96, start load 1.96, end load 2.19
# round 229, try 2: quiet at 1.97, start load 1.97, end load 2.26
# round 229, try 3: quiet at 1.68, start load 1.68, end load 2.27
# round 230, try 1: quiet at 1.84, start load 1.84, end load 1.88
# round 231, try 1: quiet at 1.88, start load 1.88, end load 1.90
# round 232, try 1: quiet at 1.90, start load 1.90, end load 1.98
# round 233, try 1: quiet at 1.98, start load 1.98, end load 3.24
# round 233, try 2: quiet at 1.91, start load 1.91, end load 2.38
# round 233, try 3: quiet at 1.82, start load 1.82, end load 1.56
# round 234, try 1: quiet at 1.56, start load 1.56, end load 1.90
# round 235, try 1: quiet at 1.90, start load 1.90, end load 2.20
# round 235, try 2: quiet at 1.86, start load 1.86, end load 1.65
# round 236, try 1: quiet at 1.65, start load 1.65, end load 2.08
# round 236, try 2: quiet at 1.96, start load 1.96, end load 1.78
# round 237, try 1: quiet at 1.78, start load 1.78, end load 2.01
# round 237, try 2: quiet at 1.77, start load 1.77, end load 1.87
# round 238, try 1: quiet at 1.87, start load 1.87, end load 2.47
# round 238, try 2: quiet at 1.58, start load 1.58, end load 1.84
# round 239, try 1: quiet at 1.84, start load 1.84, end load 1.73
# round 240, try 1: quiet at 1.73, start load 1.73, end load 1.59
# round 241, try 1: quiet at 1.59, start load 1.59, end load 1.80
# round 242, try 1: quiet at 1.80, start load 1.80, end load 2.07
# round 242, try 2: quiet at 1.76, start load 1.76, end load 2.06
# round 242, try 3: quiet at 1.59, start load 1.59, end load 1.47
# round 243, try 1: quiet at 1.47, start load 1.47, end load 1.55
# round 244, try 1: quiet at 1.55, start load 1.55, end load 2.17
# round 244, try 2: quiet at 1.85, start load 1.85, end load 2.32
# round 244, try 3: quiet at 1.82, start load 1.82, end load 1.95
# round 245, try 1: quiet at 1.95, start load 1.95, end load 1.94
# round 246, try 1: quiet at 1.94, start load 1.94, end load 2.04
# round 246, try 2: quiet at 1.96, start load 1.96, end load 2.06
# round 246, try 3: quiet at 1.55, start load 1.55, end load 1.90
# round 247, try 1: quiet at 1.90, start load 1.90, end load 1.99
# round 248, try 1: quiet at 1.99, start load 1.99, end load 5.20
# round 248, try 2: quiet at 1.93, start load 1.93, end load 2.18
# round 248, try 3: quiet at 1.89, start load 1.89, end load 1.95
# round 249, try 1: quiet at 1.95, start load 1.95, end load 2.13
# round 249, try 2: quiet at 1.74, start load 1.74, end load 2.16
# round 249, try 3: quiet at 1.66, start load 1.66, end load 2.10
# round 250, try 1: quiet at 1.79, start load 1.79, end load 2.59
# round 250, try 2: quiet at 1.75, start load 1.75, end load 1.99
# round 251, try 1: quiet at 1.99, start load 1.99, end load 2.19
# round 251, try 2: quiet at 1.71, start load 1.71, end load 1.85
# round 252, try 1: quiet at 1.85, start load 1.85, end load 2.20
# round 252, try 2: quiet at 1.74, start load 1.74, end load 2.26
# round 252, try 3: quiet at 1.52, start load 1.52, end load 1.96
# round 253, try 1: quiet at 1.96, start load 1.96, end load 2.32
# round 253, try 2: quiet at 1.73, start load 1.73, end load 2.13
# round 253, try 3: quiet at 1.66, start load 1.66, end load 1.80
# round 254, try 1: quiet at 1.80, start load 1.80, end load 2.40
# round 254, try 2: quiet at 1.91, start load 1.91, end load 3.65
# round 254, try 3: quiet at 1.81, start load 1.81, end load 3.57
# round 255, try 1: quiet at 1.89, start load 1.89, end load 2.21
# round 255, try 2: quiet at 1.80, start load 1.80, end load 2.23
# round 255, try 3: quiet at 1.93, start load 1.93, end load 1.58
# round 256, try 1: quiet at 1.58, start load 1.58, end load 1.57
# round 257, try 1: quiet at 1.57, start load 1.57, end load 1.54
# round 258, try 1: quiet at 1.54, start load 1.54, end load 2.53
# round 258, try 2: quiet at 1.60, start load 1.60, end load 2.35
# round 258, try 3: quiet at 1.67, start load 1.67, end load 1.77
# round 259, try 1: quiet at 1.77, start load 1.77, end load 1.49
# round 260, try 1: quiet at 1.49, start load 1.49, end load 2.09
# round 260, try 2: quiet at 1.81, start load 1.81, end load 1.86
# round 261, try 1: quiet at 1.86, start load 1.86, end load 1.63
# round 262, try 1: quiet at 1.63, start load 1.63, end load 1.76
# round 263, try 1: quiet at 1.76, start load 1.76, end load 1.84
# round 264, try 1: quiet at 1.84, start load 1.84, end load 1.87
# round 265, try 1: quiet at 1.87, start load 1.87, end load 2.05
# round 265, try 2: quiet at 1.80, start load 1.80, end load 2.29
# round 265, try 3: quiet at 1.96, start load 1.96, end load 1.83
# round 266, try 1: quiet at 1.83, start load 1.83, end load 1.86
# round 267, try 1: quiet at 1.86, start load 1.86, end load 1.61
# round 268, try 1: quiet at 1.61, start load 1.61, end load 1.60
# round 269, try 1: quiet at 1.60, start load 1.60, end load 2.08
# round 269, try 2: quiet at 1.77, start load 1.77, end load 2.35
# round 269, try 3: quiet at 1.59, start load 1.59, end load 1.89
# round 270, try 1: quiet at 1.89, start load 1.89, end load 2.04
# round 270, try 2: quiet at 1.74, start load 1.74, end load 2.38
# round 270, try 3: quiet at 1.98, start load 1.98, end load 2.67
# round 271, try 1: quiet at 1.66, start load 1.66, end load 1.86
# round 272, try 1: quiet at 1.86, start load 1.86, end load 2.34
# round 272, try 2: quiet at 1.89, start load 1.89, end load 1.79
# round 273, try 1: quiet at 1.79, start load 1.79, end load 2.23
# round 273, try 2: quiet at 1.95, start load 1.95, end load 2.34
# round 273, try 3: quiet at 1.96, start load 1.96, end load 2.25
# round 274, try 1: quiet at 2.00, start load 2.00, end load 2.33
# round 274, try 2: quiet at 1.85, start load 1.85, end load 1.83
# round 275, try 1: quiet at 1.83, start load 1.83, end load 2.26
# round 275, try 2: quiet at 1.79, start load 1.79, end load 2.26
# round 275, try 3: quiet at 1.65, start load 1.65, end load 1.62
# round 276, try 1: quiet at 1.62, start load 1.62, end load 2.15
# round 276, try 2: quiet at 1.82, start load 1.82, end load 1.72
# round 277, try 1: quiet at 1.72, start load 1.72, end load 1.97
# round 278, try 1: quiet at 1.97, start load 1.97, end load 2.36
# round 278, try 2: quiet at 1.96, start load 1.96, end load 1.88
# round 279, try 1: quiet at 1.88, start load 1.88, end load 1.62
# round 280, try 1: quiet at 1.62, start load 1.62, end load 2.05
# round 280, try 2: quiet at 1.94, start load 1.94, end load 2.00
# round 281, try 1: quiet at 2.00, start load 2.00, end load 2.18
# round 281, try 2: quiet at 1.64, start load 1.64, end load 1.73
# round 282, try 1: quiet at 1.73, start load 1.73, end load 2.20
# round 282, try 2: quiet at 1.87, start load 1.87, end load 2.13
# round 282, try 3: quiet at 1.97, start load 1.97, end load 3.37
# round 283, try 1: quiet at 1.99, start load 1.99, end load 2.09
# round 283, try 2: quiet at 1.60, start load 1.60, end load 1.74
# round 284, try 1: quiet at 1.74, start load 1.74, end load 1.52
# round 285, try 1: quiet at 1.52, start load 1.52, end load 1.71
# round 286, try 1: quiet at 1.71, start load 1.71, end load 2.63
# round 286, try 2: quiet at 1.98, start load 1.98, end load 2.35
# round 286, try 3: quiet at 1.91, start load 1.91, end load 2.19
# round 287, try 1: quiet at 1.78, start load 1.78, end load 2.04
# round 287, try 2: quiet at 1.85, start load 1.85, end load 2.34
# round 287, try 3: quiet at 1.81, start load 1.81, end load 1.52
# round 288, try 1: quiet at 1.52, start load 1.52, end load 1.94
# round 289, try 1: quiet at 1.94, start load 1.94, end load 2.15
# round 289, try 2: quiet at 1.98, start load 1.98, end load 1.76
# round 290, try 1: quiet at 1.76, start load 1.76, end load 2.71
# round 290, try 2: quiet at 1.75, start load 1.75, end load 1.83
# round 291, try 1: quiet at 1.83, start load 1.83, end load 1.88
# round 292, try 1: quiet at 1.88, start load 1.88, end load 2.04
# round 292, try 2: quiet at 1.49, start load 1.49, end load 1.99
# round 293, try 1: quiet at 1.99, start load 1.99, end load 2.38
# round 293, try 2: quiet at 1.95, start load 1.95, end load 2.38
# round 293, try 3: quiet at 1.63, start load 1.63, end load 2.56
# round 294, try 1: quiet at 1.87, start load 1.87, end load 2.08
# round 294, try 2: quiet at 1.82, start load 1.82, end load 2.71
# round 294, try 3: quiet at 1.85, start load 1.85, end load 4.37
# round 295, try 1: quiet at 1.85, start load 1.85, end load 2.13
# round 295, try 2: quiet at 2.00, start load 2.00, end load 1.72
# round 296, try 1: quiet at 1.72, start load 1.72, end load 2.25
# round 296, try 2: quiet at 1.70, start load 1.70, end load 1.61
# round 297, try 1: quiet at 1.61, start load 1.61, end load 1.96
# round 298, try 1: quiet at 1.96, start load 1.96, end load 1.76
# round 299, try 1: quiet at 1.76, start load 1.76, end load 2.24
# round 299, try 2: quiet at 1.99, start load 1.99, end load 2.43
# round 299, try 3: quiet at 1.95, start load 1.95, end load 1.88
# round 300, try 1: quiet at 1.88, start load 1.88, end load 2.07
# round 300, try 2: quiet at 1.89, start load 1.89, end load 1.82
# round 301, try 1: quiet at 1.82, start load 1.82, end load 1.90
# round 302, try 1: quiet at 1.90, start load 1.90, end load 2.43
# round 302, try 2: quiet at 1.83, start load 1.83, end load 2.65
# round 302, try 3: quiet at 1.83, start load 1.83, end load 1.93
# round 303, try 1: quiet at 1.93, start load 1.93, end load 1.97
# round 304, try 1: quiet at 1.97, start load 1.97, end load 2.37
# round 304, try 2: quiet at 1.62, start load 1.62, end load 2.06
# round 304, try 3: quiet at 1.67, start load 1.67, end load 2.03
# round 305, try 1: quiet at 1.93, start load 1.93, end load 3.26
# round 305, try 2: quiet at 1.74, start load 1.74, end load 3.26
# round 305, try 3: quiet at 1.74, start load 1.74, end load 1.88
# round 306, try 1: quiet at 1.88, start load 1.88, end load 3.23
# round 306, try 2: quiet at 1.83, start load 1.83, end load 2.32
# round 306, try 3: quiet at 1.88, start load 1.88, end load 1.85
# round 307, try 1: quiet at 1.85, start load 1.85, end load 2.32
# round 307, try 2: quiet at 1.54, start load 1.54, end load 1.84
# round 308, try 1: quiet at 1.84, start load 1.84, end load 2.03
# round 308, try 2: quiet at 1.90, start load 1.90, end load 1.69
# round 309, try 1: quiet at 1.69, start load 1.69, end load 2.19
# round 309, try 2: quiet at 1.79, start load 1.79, end load 2.24
# round 309, try 3: quiet at 1.71, start load 1.71, end load 1.73
# round 310, try 1: quiet at 1.73, start load 1.73, end load 2.47
# round 310, try 2: quiet at 1.81, start load 1.81, end load 1.84
# round 311, try 1: quiet at 1.84, start load 1.84, end load 1.75
# round 312, try 1: quiet at 1.75, start load 1.75, end load 2.93
# round 312, try 2: quiet at 1.90, start load 1.90, end load 1.83
# round 313, try 1: quiet at 1.83, start load 1.83, end load 1.51
# round 314, try 1: quiet at 1.51, start load 1.51, end load 1.59
# round 315, try 1: quiet at 1.59, start load 1.59, end load 1.75
# round 316, try 1: quiet at 1.75, start load 1.75, end load 2.45
# round 316, try 2: quiet at 1.90, start load 1.90, end load 1.81
# round 317, try 1: quiet at 1.81, start load 1.81, end load 1.85
# round 318, try 1: quiet at 1.85, start load 1.85, end load 2.31
# start 2026-12-04T12:31:41.163Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# round 318, try 2: quiet at 1.75, start load 1.75, end load 2.43
# round 318, try 3: quiet at 1.92, start load 1.92, end load 2.22
# round 319, try 1: quiet at 1.77, start load 1.77, end load 2.39
# round 319, try 2: quiet at 1.98, start load 1.98, end load 2.19
# round 319, try 3: quiet at 1.84, start load 1.84, end load 1.93
# round 320, try 1: quiet at 1.93, start load 1.93, end load 3.59
# round 320, try 2: quiet at 1.74, start load 1.74, end load 2.57
# round 320, try 3: quiet at 1.81, start load 1.81, end load 2.12
# round 321, try 1: quiet at 1.70, start load 1.70, end load 2.42
# round 321, try 2: quiet at 1.88, start load 1.88, end load 3.06
# round 321, try 3: quiet at 1.92, start load 1.92, end load 2.98
# start 2026-12-04T14:03:20.358Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# start 2026-12-04T14:55:56.578Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# start 2026-12-04T15:25:56.436Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# round 322, try 1: quiet at 1.94, start load 1.94, end load 2.13
# round 322, try 2: quiet at 1.61, start load 1.61, end load 1.96
# round 323, try 1: quiet at 1.96, start load 1.96, end load 3.00
# start 2026-12-04T16:37:33.720Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# start 2026-12-04T17:01:38.159Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# start 2026-12-04T17:21:59.392Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# round 323, try 2: quiet at 1.90, start load 1.90, end load 2.12
# round 323, try 3: quiet at 1.68, start load 1.68, end load 3.48
# round 324, try 1: quiet at 1.77, start load 1.77, end load 2.61
# round 324, try 2: quiet at 2.00, start load 2.00, end load 2.12
# round 324, try 3: quiet at 1.81, start load 1.81, end load 1.64
# round 325, try 1: quiet at 1.64, start load 1.64, end load 2.10
# round 325, try 2: quiet at 1.83, start load 1.83, end load 2.41
# round 325, try 3: quiet at 1.68, start load 1.68, end load 3.14
# round 326, try 1: quiet at 1.87, start load 1.87, end load 2.35
# round 326, try 2: quiet at 1.94, start load 1.94, end load 3.91
# round 326, try 3: quiet at 1.66, start load 1.66, end load 1.76
# round 327, try 1: quiet at 1.76, start load 1.76, end load 1.97
# round 328, try 1: quiet at 1.97, start load 1.97, end load 1.64
# round 329, try 1: quiet at 1.64, start load 1.64, end load 1.68
# round 330, try 1: quiet at 1.68, start load 1.68, end load 2.12
# round 330, try 2: quiet at 1.65, start load 1.65, end load 1.63
# round 331, try 1: quiet at 1.63, start load 1.63, end load 2.02
# round 331, try 2: quiet at 1.73, start load 1.73, end load 1.62
# round 332, try 1: quiet at 1.62, start load 1.62, end load 2.48
# round 332, try 2: quiet at 1.84, start load 1.84, end load 1.90
# round 333, try 1: quiet at 1.90, start load 1.90, end load 2.54
# round 333, try 2: quiet at 1.94, start load 1.94, end load 1.54
# round 334, try 1: quiet at 1.54, start load 1.54, end load 1.71
# round 335, try 1: quiet at 1.71, start load 1.71, end load 2.32
# round 335, try 2: quiet at 1.81, start load 1.81, end load 2.50
# round 335, try 3: quiet at 1.78, start load 1.78, end load 1.74
# round 336, try 1: quiet at 1.74, start load 1.74, end load 1.85
# round 337, try 1: quiet at 1.85, start load 1.85, end load 2.38
# round 337, try 2: quiet at 1.78, start load 1.78, end load 1.85
# round 338, try 1: quiet at 1.85, start load 1.85, end load 1.78
# round 339, try 1: quiet at 1.78, start load 1.78, end load 1.82
# round 340, try 1: quiet at 1.82, start load 1.82, end load 1.96
# round 341, try 1: quiet at 1.96, start load 1.96, end load 2.58
# round 341, try 2: quiet at 1.86, start load 1.86, end load 2.45
# round 341, try 3: quiet at 1.99, start load 1.99, end load 2.18
# round 342, try 1: quiet at 1.94, start load 1.94, end load 2.48
# round 342, try 2: quiet at 1.60, start load 1.60, end load 2.50
# round 342, try 3: quiet at 2.00, start load 2.00, end load 2.46
# round 343, try 1: quiet at 1.82, start load 1.82, end load 1.97
# round 344, try 1: quiet at 1.97, start load 1.97, end load 2.47
# round 344, try 2: quiet at 1.91, start load 1.91, end load 2.09
# round 344, try 3: quiet at 1.87, start load 1.87, end load 5.84
# round 345, try 1: quiet at 1.80, start load 1.80, end load 2.21
# round 345, try 2: quiet at 1.92, start load 1.92, end load 2.09
# round 345, try 3: quiet at 1.65, start load 1.65, end load 2.66
# round 346, try 1: quiet at 1.98, start load 1.98, end load 2.63
# round 346, try 2: quiet at 1.78, start load 1.78, end load 2.38
# round 346, try 3: quiet at 1.60, start load 1.60, end load 2.01
# round 347, try 1: quiet at 1.99, start load 1.99, end load 2.29
# round 347, try 2: quiet at 1.90, start load 1.90, end load 1.99
# round 348, try 1: quiet at 1.99, start load 1.99, end load 2.39
# round 348, try 2: quiet at 1.76, start load 1.76, end load 1.90
# round 349, try 1: quiet at 1.90, start load 1.90, end load 2.47
# round 349, try 2: quiet at 1.89, start load 1.89, end load 1.71
# round 350, try 1: quiet at 1.71, start load 1.71, end load 2.04
# round 350, try 2: quiet at 1.79, start load 1.79, end load 2.63
# round 350, try 3: quiet at 1.70, start load 1.70, end load 2.04
# round 351, try 1: quiet at 1.71, start load 1.71, end load 1.63
# round 352, try 1: quiet at 1.63, start load 1.63, end load 1.62
# round 353, try 1: quiet at 1.62, start load 1.62, end load 1.95
# round 354, try 1: quiet at 1.95, start load 1.95, end load 2.21
# round 354, try 2: quiet at 1.68, start load 1.68, end load 2.10
# round 354, try 3: quiet at 1.85, start load 1.85, end load 2.41
# round 355, try 1: quiet at 1.90, start load 1.90, end load 2.84
# round 355, try 2: quiet at 1.96, start load 1.96, end load 2.09
# round 355, try 3: quiet at 1.93, start load 1.93, end load 2.04
# round 356, try 1: quiet at 1.99, start load 1.99, end load 2.24
# round 356, try 2: quiet at 1.95, start load 1.95, end load 2.54
# round 356, try 3: quiet at 1.72, start load 1.72, end load 1.95
# round 357, try 1: quiet at 1.95, start load 1.95, end load 2.10
# round 357, try 2: quiet at 1.92, start load 1.92, end load 2.19
# round 357, try 3: quiet at 1.98, start load 1.98, end load 1.82
# round 358, try 1: quiet at 1.82, start load 1.82, end load 2.02
# round 358, try 2: quiet at 1.55, start load 1.55, end load 1.63
# round 359, try 1: quiet at 1.63, start load 1.63, end load 2.94
# round 359, try 2: quiet at 1.85, start load 1.85, end load 2.58
# round 359, try 3: quiet at 1.67, start load 1.67, end load 1.97
# round 360, try 1: quiet at 1.97, start load 1.97, end load 2.38
# round 360, try 2: quiet at 1.82, start load 1.82, end load 2.14
# round 360, try 3: quiet at 1.83, start load 1.83, end load 1.92
# round 361, try 1: quiet at 1.92, start load 1.92, end load 2.38
# round 361, try 2: quiet at 1.83, start load 1.83, end load 2.10
# round 361, try 3: quiet at 1.83, start load 1.83, end load 2.22
# round 362, try 1: quiet at 1.87, start load 1.87, end load 3.25
# round 362, try 2: quiet at 1.96, start load 1.96, end load 2.52
# round 362, try 3: quiet at 1.99, start load 1.99, end load 2.03
# round 363, try 1: quiet at 1.75, start load 1.75, end load 2.17
# round 363, try 2: quiet at 1.81, start load 1.81, end load 2.16
# round 363, try 3: quiet at 1.98, start load 1.98, end load 1.81
# round 364, try 1: quiet at 1.81, start load 1.81, end load 2.89
# round 364, try 2: quiet at 1.80, start load 1.80, end load 2.38
# round 364, try 3: quiet at 1.85, start load 1.85, end load 1.82
# round 365, try 1: quiet at 1.82, start load 1.82, end load 2.35
# round 365, try 2: quiet at 1.78, start load 1.78, end load 1.65
# round 366, try 1: quiet at 1.65, start load 1.65, end load 2.31
# round 366, try 2: quiet at 1.91, start load 1.91, end load 1.90
# round 367, try 1: quiet at 1.90, start load 1.90, end load 2.43
# round 367, try 2: quiet at 1.91, start load 1.91, end load 2.27
# round 367, try 3: quiet at 1.95, start load 1.95, end load 2.07
# round 368, try 1: quiet at 1.88, start load 1.88, end load 2.46
# round 368, try 2: quiet at 1.67, start load 1.67, end load 1.64
# round 369, try 1: quiet at 1.64, start load 1.64, end load 2.27
# round 369, try 2: quiet at 1.53, start load 1.53, end load 2.19
# round 369, try 3: quiet at 1.98, start load 1.98, end load 1.80
# round 370, try 1: quiet at 1.80, start load 1.80, end load 2.79
# round 370, try 2: quiet at 1.95, start load 1.95, end load 2.70
# round 370, try 3: quiet at 1.54, start load 1.54, end load 1.58
# round 371, try 1: quiet at 1.58, start load 1.58, end load 2.19
# round 371, try 2: quiet at 1.68, start load 1.68, end load 2.00
# round 372, try 1: quiet at 2.00, start load 2.00, end load 5.32
# round 372, try 2: quiet at 1.77, start load 1.77, end load 2.31
# round 372, try 3: quiet at 1.46, start load 1.46, end load 1.92
# round 373, try 1: quiet at 1.92, start load 1.92, end load 2.13
# round 373, try 2: quiet at 1.87, start load 1.87, end load 2.35
# round 373, try 3: quiet at 1.75, start load 1.75, end load 2.03
# round 374, try 1: quiet at 1.79, start load 1.79, end load 2.01
# round 374, try 2: quiet at 1.99, start load 1.99, end load 2.16
# round 374, try 3: quiet at 1.82, start load 1.82, end load 9.31
# round 375, try 1: quiet at 1.95, start load 1.95, end load 1.60
# round 376, try 1: quiet at 1.60, start load 1.60, end load 2.24
# round 376, try 2: quiet at 1.85, start load 1.85, end load 2.27
# round 376, try 3: quiet at 1.98, start load 1.98, end load 2.09
# round 377, try 1: quiet at 1.56, start load 1.56, end load 2.15
# round 377, try 2: quiet at 1.60, start load 1.60, end load 2.26
# round 377, try 3: quiet at 1.57, start load 1.57, end load 1.81
# round 378, try 1: quiet at 1.81, start load 1.81, end load 2.20
# round 378, try 2: quiet at 1.75, start load 1.75, end load 1.57
# round 379, try 1: quiet at 1.57, start load 1.57, end load 2.50
# round 379, try 2: quiet at 1.85, start load 1.85, end load 2.09
# round 379, try 3: quiet at 1.62, start load 1.62, end load 1.95
# round 380, try 1: quiet at 1.95, start load 1.95, end load 2.71
# round 380, try 2: quiet at 1.98, start load 1.98, end load 2.46
# round 380, try 3: quiet at 1.89, start load 1.89, end load 2.82
# round 381, try 1: quiet at 1.83, start load 1.83, end load 2.25
# round 381, try 2: quiet at 1.93, start load 1.93, end load 2.31
# round 381, try 3: quiet at 1.84, start load 1.84, end load 1.77
# round 382, try 1: quiet at 1.77, start load 1.77, end load 1.76
# round 383, try 1: quiet at 1.76, start load 1.76, end load 2.62
# round 383, try 2: quiet at 1.82, start load 1.82, end load 2.14
# round 383, try 3: quiet at 1.82, start load 1.82, end load 2.19
# round 384, try 1: quiet at 1.83, start load 1.83, end load 2.22
# round 384, try 2: quiet at 1.86, start load 1.86, end load 1.80
# round 385, try 1: quiet at 1.80, start load 1.80, end load 2.33
# round 385, try 2: quiet at 1.97, start load 1.97, end load 2.11
# round 385, try 3: quiet at 1.87, start load 1.87, end load 2.23
# round 386, try 1: quiet at 1.78, start load 1.78, end load 1.89
# round 387, try 1: quiet at 1.89, start load 1.89, end load 2.77
# round 387, try 2: quiet at 1.88, start load 1.88, end load 2.15
# round 387, try 3: quiet at 1.97, start load 1.97, end load 3.51
# round 388, try 1: quiet at 1.95, start load 1.95, end load 2.57
# round 388, try 2: quiet at 1.74, start load 1.74, end load 1.76
# round 389, try 1: quiet at 1.76, start load 1.76, end load 1.83
# round 390, try 1: quiet at 1.83, start load 1.83, end load 3.48
# round 390, try 2: quiet at 1.98, start load 1.98, end load 1.97
# round 391, try 1: quiet at 1.97, start load 1.97, end load 2.13
# round 391, try 2: quiet at 1.66, start load 1.66, end load 2.17
# round 391, try 3: quiet at 1.58, start load 1.58, end load 1.51
# round 392, try 1: quiet at 1.51, start load 1.51, end load 2.69
# round 392, try 2: quiet at 1.49, start load 1.49, end load 2.16
# start 2026-12-04T22:02:17.287Z: repset f6af5ef, tree clean, dist current
# arguments: --wait-quiet
# machine: Apple M2 Max, Darwin 25.6.0
# node v26.13.1, bun 1.4.4, repset f6af5ef, tree clean, dist current
# rounds: wait for a one-minute load under 2.00, rejected when ending at 2.00 or above
# load: 0 busy workers
# runtimes node,bun: 12 bodies of scripts/design/timing/empty-body-ratio.bench.ts
# round 392, try 3: quiet at 1.61, start load 1.61, end load 2.07
# round 393, try 1: quiet at 1.99, start load 1.99, end load 2.33
# round 393, try 2: quiet at 1.92, start load 1.92, end load 2.85
# round 393, try 3: quiet at 1.78, start load 1.78, end load 1.77
# round 394, try 1: quiet at 1.77, start load 1.77, end load 2.20
# round 394, try 2: quiet at 1.78, start load 1.78, end load 1.79
# round 395, try 1: quiet at 1.79, start load 1.79, end load 2.04
# round 395, try 2: quiet at 1.87, start load 1.87, end load 1.54
# round 396, try 1: quiet at 1.54, start load 1.54, end load 1.79

# rounds rejected for their end load: each try's start and end one-minute load
round  try  start load  end load
    2    1        1.60      2.10
    2    2        1.88      2.80
   11    1        1.67      2.60
   12    1        1.99      2.93
   14    1        1.72      2.09
   14    2        1.88      2.38
   15    1        1.97      2.54
   15    2        1.95      2.53
   17    1        1.87      2.12
   18    1        1.92      2.55
   21    1        1.59      2.94
   22    1        1.97      2.28
   22    2        1.61      2.06
   25    1        1.81      2.96
   30    1        1.96      2.00
   32    1        1.58      2.70
   38    1        1.56      2.78
   40    1        1.63      2.55
   40    2        1.92      2.81
   41    1        1.78      2.26
   42    1        1.85      2.24
   49    1        1.83      2.29
   49    2        1.94      2.22
   51    1        1.63      2.18
   53    1        1.96      2.04
   57    1        1.93      2.24
   57    2        1.65      2.22
   59    1        1.83      2.24
   60    1        1.89      2.30
   66    1        1.96      2.32
   72    1        1.82      2.05
   72    2        1.58      2.07
   74    1        1.83      4.03
   75    1        1.93      2.16
   79    1        1.78      2.23
   80    1        1.87      2.20
   86    1        1.68      2.01
   86    2        1.53      2.42
   89    1        1.36      2.19
   89    2        1.79      2.07
   90    1        1.86      2.32
   91    1        1.89      2.41
   93    1        1.76      2.11
   94    1        1.96      2.59
   95    1        1.88      2.08
   98    1        1.73      2.65
  106    1        1.85      2.50
  106    2        1.67      2.16
  107    1        1.70      2.67
  109    1        1.92      2.15
  110    1        1.86      2.44
  110    2        1.93      2.32
  113    1        1.89      2.19
  114    1        1.75      2.12
  114    2        1.95      2.72
  115    1        1.67      2.29
  116    1        1.74      2.03
  117    1        1.75      2.09
  118    1        1.98      2.15
  120    1        1.90      2.00
  121    1        1.65      2.25
  123    1        1.72      2.15
  123    2        1.87      2.43
  127    1        1.93      2.19
  129    1        1.67      2.07
  132    1        1.77      2.05
  132    2        1.95      2.30
  134    1        1.93      2.17
  135    1        1.76      2.21
  135    2        1.91      2.33
  137    1        1.83      2.00
  143    1        1.88      2.33
  151    1        1.93      2.54
  151    2        1.98      2.21
  153    1        1.70      2.46
  153    2        2.00      2.47
  155    1        1.81      2.06
  158    1        1.93      2.27
  160    1        1.86      2.03
  161    1        2.00      4.31
  163    1        1.74      2.30
  167    1        1.86      4.73
  168    1        1.94      2.32
  168    2        1.81      2.49
  169    1        1.60      2.32
  172    1        1.95      2.14
  174    1        1.71      2.17
  174    2        1.95      2.87
  178    1        1.93      2.25
  179    1        1.76      2.39
  183    1        1.81      3.16
  184    1        1.81      2.62
  191    1        1.93      2.50
  193    1        1.98      2.42
  193    2        1.66      2.37
  196    1        1.74      2.52
  198    1        1.47      2.32
  199    1        1.97      2.37
  199    2        1.95      2.08
  201    1        1.89      3.26
  201    2        1.62      2.21
  205    1        2.00      2.36
  205    2        1.99      2.29
  207    1        1.58      2.07
  209    1        1.98      2.45
  212    1        1.98      2.67
  217    1        1.85      2.10
  219    1        1.82      2.25
  219    2        1.87      2.16
  220    1        1.74      2.21
  225    1        1.74      2.06
  225    2        1.67      2.54
  227    1        1.66      2.49
  233    1        1.98      3.24
  233    2        1.91      2.38
  235    1        1.90      2.20
  236    1        1.65      2.08
  237    1        1.78      2.01
  238    1        1.87      2.47
  242    1        1.80      2.07
  242    2        1.76      2.06
  244    1        1.55      2.17
  244    2        1.85      2.32
  246    1        1.94      2.04
  246    2        1.96      2.06
  248    1        1.99      5.20
  248    2        1.93      2.18
  250    1        1.79      2.59
  251    1        1.99      2.19
  252    1        1.85      2.20
  252    2        1.74      2.26
  253    1        1.96      2.32
  253    2        1.73      2.13
  255    1        1.89      2.21
  255    2        1.80      2.23
  258    1        1.54      2.53
  258    2        1.60      2.35
  260    1        1.49      2.09
  265    1        1.87      2.05
  265    2        1.80      2.29
  269    1        1.60      2.08
  269    2        1.77      2.35
  272    1        1.86      2.34
  274    1        2.00      2.33
  275    1        1.83      2.26
  275    2        1.79      2.26
  276    1        1.62      2.15
  278    1        1.97      2.36
  280    1        1.62      2.05
  281    1        2.00      2.18
  283    1        1.99      2.09
  287    1        1.78      2.04
  287    2        1.85      2.34
  289    1        1.94      2.15
  290    1        1.76      2.71
  292    1        1.88      2.04
  295    1        1.85      2.13
  296    1        1.72      2.25
  299    1        1.76      2.24
  299    2        1.99      2.43
  300    1        1.88      2.07
  302    1        1.90      2.43
  302    2        1.83      2.65
  305    1        1.93      3.26
  305    2        1.74      3.26
  306    1        1.88      3.23
  306    2        1.83      2.32
  307    1        1.85      2.32
  308    1        1.84      2.03
  309    1        1.69      2.19
  309    2        1.79      2.24
  310    1        1.73      2.47
  312    1        1.75      2.93
  316    1        1.75      2.45
  319    1        1.77      2.39
  319    2        1.98      2.19
  322    1        1.94      2.13
  324    1        1.77      2.61
  324    2        2.00      2.12
  326    1        1.87      2.35
  326    2        1.94      3.91
  330    1        1.68      2.12
  331    1        1.63      2.02
  332    1        1.62      2.48
  333    1        1.90      2.54
  335    1        1.71      2.32
  335    2        1.81      2.50
  337    1        1.85      2.38
  347    1        1.99      2.29
  348    1        1.99      2.39
  349    1        1.90      2.47
  356    1        1.99      2.24
  356    2        1.95      2.54
  357    1        1.95      2.10
  357    2        1.92      2.19
  358    1        1.82      2.02
  359    1        1.63      2.94
  359    2        1.85      2.58
  360    1        1.97      2.38
  360    2        1.82      2.14
  363    1        1.75      2.17
  363    2        1.81      2.16
  364    1        1.81      2.89
  364    2        1.80      2.38
  365    1        1.82      2.35
  366    1        1.65      2.31
  368    1        1.88      2.46
  369    1        1.64      2.27
  369    2        1.53      2.19
  370    1        1.80      2.79
  370    2        1.95      2.70
  371    1        1.58      2.19
  372    1        2.00      5.32
  372    2        1.77      2.31
  377    1        1.56      2.15
  377    2        1.60      2.26
  378    1        1.81      2.20
  379    1        1.57      2.50
  379    2        1.85      2.09
  381    1        1.83      2.25
  381    2        1.93      2.31
  384    1        1.83      2.22
  388    1        1.95      2.57
  390    1        1.83      3.48
  391    1        1.97      2.13
  391    2        1.66      2.17
  393    1        1.99      2.33
  393    2        1.92      2.85
  394    1        1.77      2.20
  395    1        1.79      2.04

# rounds lost after 3 rejected tries: each try's start/end load
round                            loads
    1  1.68/2.61, 1.58/2.49, 1.70/2.17
    3  1.93/2.58, 1.74/2.01, 1.56/2.05
    4  1.99/2.49, 1.97/2.34, 1.56/6.92
    5  1.43/2.07, 1.58/2.02, 1.89/2.21
    7  1.97/4.17, 1.93/2.04, 1.86/2.63
    8  1.68/2.36, 1.85/2.62, 1.77/3.08
   10  1.84/2.18, 1.68/2.01, 1.69/2.11
   16  1.92/2.22, 1.94/2.13, 1.85/2.62
   19  1.84/2.56, 1.69/2.22, 1.76/2.56
   23  1.95/2.13, 1.76/2.19, 1.96/2.12
   24  1.89/2.76, 1.82/2.39, 1.97/2.68
   33  1.87/2.71, 1.69/2.80, 1.78/2.11
   34  1.86/2.30, 1.99/2.21, 1.95/2.22
   36  1.91/2.12, 1.67/2.16, 1.96/2.42
   44  1.73/2.83, 1.99/3.51, 1.75/2.61
   48  1.66/2.05, 1.94/2.46, 1.90/2.02
   52  1.92/2.23, 1.68/2.09, 2.00/3.14
   56  1.98/2.44, 1.86/2.69, 1.97/2.01
   63  1.98/2.45, 1.40/2.59, 1.50/2.11
   65  1.78/2.50, 1.93/2.67, 1.72/2.02
   67  1.69/2.18, 1.79/2.37, 1.60/2.49
   70  1.49/2.28, 1.97/4.08, 1.51/2.34
   71  1.98/2.09, 1.66/2.13, 1.78/2.07
   78  1.91/2.01, 1.51/2.03, 1.85/2.52
   83  1.41/4.09, 1.99/2.91, 1.79/2.24
   84  1.85/3.12, 1.99/2.08, 1.73/2.09
   87  1.88/2.60, 1.81/2.74, 1.74/2.44
   88  1.65/2.56, 1.88/2.06, 1.88/2.25
  103  1.80/2.69, 1.96/2.81, 1.60/2.25
  105  1.45/2.20, 1.98/2.29, 1.97/2.00
  108  1.83/2.21, 1.52/2.46, 1.80/2.39
  125  1.95/2.45, 1.88/2.48, 2.00/3.11
  131  1.90/2.35, 1.91/2.06, 1.74/2.45
  139  1.77/4.69, 1.91/2.54, 1.92/2.04
  140  1.99/2.27, 1.91/2.45, 1.83/2.80
  144  1.95/2.19, 1.89/2.69, 1.72/2.32
  150  1.99/3.07, 1.86/2.08, 2.00/2.40
  156  1.87/2.10, 1.92/2.47, 1.68/2.35
  164  1.80/2.11, 1.90/2.42, 1.76/2.50
  165  1.93/2.29, 1.94/2.24, 1.87/2.26
  175  1.67/2.19, 1.99/2.10, 1.80/2.63
  182  1.80/2.94, 1.58/2.28, 1.98/2.25
  187  1.70/2.78, 1.66/2.14, 1.51/2.07
  202  1.99/2.21, 1.98/2.51, 1.89/2.48
  208  1.84/2.44, 1.76/2.31, 1.98/2.00
  214  1.73/2.60, 1.98/2.29, 1.86/2.15
  215  1.75/2.11, 1.79/2.01, 1.71/4.25
  216  1.65/2.04, 1.68/2.13, 1.98/3.09
  218  1.77/2.13, 1.84/2.08, 1.86/2.53
  222  1.79/2.74, 1.96/2.19, 1.63/2.10
  224  1.92/2.28, 1.73/2.02, 1.94/2.17
  228  1.70/2.02, 1.70/2.43, 1.79/2.45
  229  1.96/2.19, 1.97/2.26, 1.68/2.27
  249  1.95/2.13, 1.74/2.16, 1.66/2.10
  254  1.80/2.40, 1.91/3.65, 1.81/3.57
  270  1.89/2.04, 1.74/2.38, 1.98/2.67
  273  1.79/2.23, 1.95/2.34, 1.96/2.25
  282  1.73/2.20, 1.87/2.13, 1.97/3.37
  286  1.71/2.63, 1.98/2.35, 1.91/2.19
  293  1.99/2.38, 1.95/2.38, 1.63/2.56
  294  1.87/2.08, 1.82/2.71, 1.85/4.37
  304  1.97/2.37, 1.62/2.06, 1.67/2.03
  318  1.85/2.31, 1.75/2.43, 1.92/2.22
  320  1.93/3.59, 1.74/2.57, 1.81/2.12
  321  1.70/2.42, 1.88/3.06, 1.92/2.98
  323  1.96/3.00, 1.90/2.12, 1.68/3.48
  325  1.64/2.10, 1.83/2.41, 1.68/3.14
  341  1.96/2.58, 1.86/2.45, 1.99/2.18
  342  1.94/2.48, 1.60/2.50, 2.00/2.46
  344  1.97/2.47, 1.91/2.09, 1.87/5.84
  345  1.80/2.21, 1.92/2.09, 1.65/2.66
  346  1.98/2.63, 1.78/2.38, 1.60/2.01
  350  1.71/2.04, 1.79/2.63, 1.70/2.04
  354  1.95/2.21, 1.68/2.10, 1.85/2.41
  355  1.90/2.84, 1.96/2.09, 1.93/2.04
  361  1.92/2.38, 1.83/2.10, 1.83/2.22
  362  1.87/3.25, 1.96/2.52, 1.99/2.03
  367  1.90/2.43, 1.91/2.27, 1.95/2.07
  373  1.92/2.13, 1.87/2.35, 1.75/2.03
  374  1.79/2.01, 1.99/2.16, 1.82/9.31
  376  1.60/2.24, 1.85/2.27, 1.98/2.09
  380  1.95/2.71, 1.98/2.46, 1.89/2.82
  383  1.76/2.62, 1.82/2.14, 1.82/2.19
  385  1.80/2.33, 1.97/2.11, 1.87/2.23
  387  1.89/2.77, 1.88/2.15, 1.97/3.51
  392  1.51/2.69, 1.49/2.16, 1.61/2.07
```

<!-- /docs -->
