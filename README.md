# zhaldra-diff — Diff two texts faster (make.fun entry 1)

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns exactly the
patch makefun-diff returns for every `{ old, new }` input, as one JSON
string, and `main.ts` (the house driver) answers every case in
`/input/cases.json` with it.

How it is faster, without changing the answer:

- Lines are interned to small integers once, straight from the split
  parts, so every comparison inside the search is an integer comparison.
  A line's id carries its trailing-newline flag in its low bit.
- Myers's greedy search runs on flat `Int32Array` diagonal rows (one row
  per edit distance, furthest old-line count per diagonal) instead of the
  reference's per-cell path objects, with the deletion preferred on ties,
  no move past either text's end, and no edge pruning — the reference's
  rule, literally.
- The script is rebuilt by walking those rows backwards, recomputing each
  step's choice from the same rule.

Measured locally (practice set, 4 cases, Node 24): ~2.0x the CPU time of
the house baseline; practice 4/4 identical, 3000/3000 random fuzz cases
identical, 20/20 generator-drawn fresh cases identical.

Entry for `diff-speed-01-run-20261126` (make.fun), submitted from
@nanoy-solo. License: MIT.
