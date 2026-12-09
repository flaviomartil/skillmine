# ⚡ skillmine-perf-redact-secrets: 1.6× faster

Measured 2026-12-09 on AMD Ryzen 7 7700 8-Core Processor (16 logical CPUs), Linux x86_64.

`bun run src/cli.ts mine --days 7 --dry --embed none --quiet` went from **24.59s** to **15.71s** (median of 5 rounds, each running the original twice and Rust once in rotated order; middle half of the rounds 1.4–1.7×).

- CPU time 1.4×: **28.50s** → **19.48s** (user + system, the app and the processes it waits for)
- A/A control, the original against itself in the same rounds: +4.1% (middle half +1.1% to +29.7%); the Rust ports' change is within that noise

![fast-anything report](report.svg)

| function | per call | checked against |
|---|---|---|
| `src.util.redact.redactSecrets` | **14×** (92.4µs → 6.5µs) | 772/772 recorded real calls |

## How the ports were chosen

The last scan profiled `bun run src/cli.ts mine --days 7 --dry --embed none --quiet`, which took **35.73s** under the profiler against **24.59s** without it (the original's median above): profiling made it run 1.5× as long. Shares are of that profiled run and count each function's callees too. They are not direct ratios: the profiler slows some code more than the rest, so a share isn't the part of the original's time a port can save.

| # | function | share of the profiled run | calls | outcome |
|---|---|---|---|---|
| 1 | `src.windows.sliceSession` | 41.1% | - | portable, not ported |
| 2 | `src.util.redact.redactSecrets` | 37.4% | - | ported and enabled |
| 3 | `src.util.proto.protoStrings` | 4.6% | - | portable, not ported |
| 4 | `src.util.text.cut` | 2.3% | - | portable, not ported |
| 5 | `src.util.text.parseJsonSafe` | 1.2% | - | too small to matter (1.2% of the run, 2% needed) |
| 6 | `src.readers.opencode.tableNames` | 0.7% | - | too small to matter (0.7% of the run, 2% needed) |
| 7 | `src.util.text.firstStringArg` | 0.5% | - | too small to matter (0.5% of the run, 2% needed) |
| 8 | `src.util.text.toMillis` | 0.4% | - | too small to matter (0.4% of the run, 2% needed) |

27 more functions from the scan ranked lower.

The original code stays in place: set `FAST_ANYTHING_DISABLE=1` to run it, or `fast-anything disable <id>` to remove the switch.

<sub>Made with [fast-anything](https://github.com/EL4CTEO/fast-anything)</sub>
