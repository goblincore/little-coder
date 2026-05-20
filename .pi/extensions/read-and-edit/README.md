# read_and_edit

Compound tool that collapses the typical `read → edit` two-turn pattern into one round-trip.

## What it does

```
read_and_edit({
  file_path,
  old_string,
  new_string,
  expect_match_count?  // default 1
})
```

- Reads the file, validates `old_string` match count, applies the replacement, writes back.
- On success: returns ±3 lines of context around the edit so the model can verify visually.
- On `old_string` not found: returns the file body (head + tail for files > 120 lines) **in the same tool-call result** so the model can retry in the next turn without a separate `read` call.
- On ambiguous match count: returns the count and asks the model to either add surrounding context to make `old_string` unique, or explicitly set `expect_match_count`.

## Why

Each LLM turn carries ~500–1000 tokens of overhead (system prompt + tool schemas + prior turns). Collapsing `read → edit` from two turns to one saves a full forward pass — empirically ~5s of wall-clock on Qwen3.6-A3B local.

## Benchmark

10-task custom suite (bug-fixes, refactors, small edits, test-driven) against Qwen3.6-35B-A3B Mini via lil, default config + this extension:

| Task | lil (default) | lil + read_and_edit | Δ |
|---|---|---|---|
| bug-fizzbuzz | 60.0s | 42.9s | −29% |
| bug-off-by-one | 44.7s | 22.8s | **−49%** |
| bug-crash | 42.8s | 21.8s | **−49%** |
| feature-add-method | 62.5s | 51.7s | −17% |
| feature-add-route | 45.1s | 39.6s | −12% |
| refactor-extract | 67.5s | 47.9s | −29% |
| test-pass | 68.1s | 54.6s | −20% |
| add-flag | 139.2s | 68.8s | **−51%** |
| find-todo | 62.5s | 48.8s | −22% |
| json-fix | 44.7s | 35.7s | −20% |
| **Total** | **637s** | **434s** | **−32%** |

Pass rate: 10/10 → 10/10 (no regressions). Biggest wins on tasks that genuinely need to inspect a file before editing it.

## Origin

The compound-tool idea is borrowed from [SmallCode](https://github.com/Doorman11991/smallcode). The rest of SmallCode's stack (forgiving parser, decompose loop, MarrowScript runtime) was tested on the same model and did not yield comparable wins on Qwen3.6-A3B, so only this mechanism is ported.
