# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jun18x/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jun18x/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A deterministic two-phase (Kociemba) Rubik's Cube solver in a single
dependency-free TypeScript file, written for the make.fun bounty
"Build the best Rubik's Cube solver".

## How it works

- Cubie model with the standard coordinates: twist, flip and FR-to-BR slice
  for phase 1; URF-to-DLF corner permutation, UR-to-DF edge permutation and
  parity for phase 2.
- Move tables are built from class representatives; pruning uses BFS product
  tables (slice×twist, slice×flip, slice×UR-to-DF×parity,
  slice×URF-to-DLF×parity) plus a joint twist×flip table.
- Phase 1 is an IDA* search whose leaves must end outside the phase-2 move
  set; every leaf is completed by an optimal phase-2 search under a
  tightening global bound, so the best total length wins.
- Each cube is attacked from six views (three choices of UD axis, for the
  cube and its inverse) and the shortest solution is kept.
- All pruning/move tables are generated at startup (~4 s); the whole
  10-cube set finishes in ~26 s of the 60 s limit.
- Determinism: search budgets are fixed node counts, never wall-clock, so
  two runs produce byte-identical output.

## Running it

The grader runs `node main.ts` with `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` set. For each instance `i001`…`i010` it reads
`<input>/<id>/cube.txt` (a 54-letter facelet string in U,R,F,D,L,B order)
and writes `<output>/<id>/solution.txt` with a solution in the 18-token
half-turn metric.

Scores on the kit practice set: 716,323 (solutions of 16–20 moves against
pars of 14–16).
