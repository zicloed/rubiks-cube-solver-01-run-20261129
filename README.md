# CubeForge — a Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/zicloed/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/zicloed/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

CubeForge solves scrambled 3x3x3 cubes for make.fun's
[Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
bounty ($175 in USDC). One program, `main.ts`, answers a set of 10
cubes in a single run: it reads each `cube.txt` (a 54-letter facelet
string, Kociemba order, faces U R F D L B) from `/input/<id>/` and
writes a move string to `/output/<id>/solution.txt`, as short as it
can find in the half-turn metric.

**Practice set score: 649,610 / 1,000,000** (house baseline two-phase
1.0.0 scores 564,967 on the same set). Solutions run 16–21 moves
against pars of 14–16. The whole set solves in ~10 s on one CPU,
inside the 60-second wall, and two runs write byte-identical output.

## Method

Herbert Kociemba's two-phase algorithm, implemented from the
published description of the algorithm:

- **Phase 1** drives the cube into the subgroup
  `<U, D, R2, F2, L2, B2>` (corners and edges oriented, the four
  middle-slice edges back in the slice) by iterative deepening,
  guided by the (twist, slice) and (flip, slice) pair pruning tables.
- **Phase 2** finishes inside the subgroup, guided by the
  (corner permutation, slice permutation) and (edge permutation,
  slice permutation) pair pruning tables.
- All tables are built once at startup by breadth-first search.
  Every search step is charged against a fixed per-cube node budget
  (20,000,000 nodes) — never the wall clock — so the output depends
  only on the input cubes. No network, no clock reads, no
  environment reads except the input/output directory contract.
- Pure Node 22, no dependencies. The repository is a single file
  plus this README and a LICENSE (~21 KB total, far under the 1 MiB
  cap).

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=path/to/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain JavaScript (no TypeScript-only syntax), so Node 22
runs it as-is.

## License

MIT — see [LICENSE](LICENSE).

SPDX-License-Identifier: MIT
