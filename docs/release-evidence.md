# tenant-roulette: development verification

**Not 1.0 or release ready.** Version 0.0.0-dev.2. SHA-256: ff7f6d2e4048298dfdad078820c83510b4c3ac8cb8515fca3f5556415c0ef28b. Packed size: 176080 bytes.

| Requirement | State | Evidence |
|---|---|---|
| Linux matrix | passed | 59/59 on Node 22.23.5, 24.22.3, and 26.14.0 on Linux x64. |
| macOS and Windows check and packaging jobs | blocked | Nine jobs configured; non-Linux GitHub-hosted jobs have not run. |
| Exact tarball install and installed example | passed | 80 files; offline install with scripts off; ESM, CJS dynamic import, types, schemas and CLI checked. |
| Fresh supervised process per trial | passed | Linux verified new module state per trial, wrong source not dispatched, watchdog and cancellation. |
| Owner-approved synthetic regression replacing known-vulnerability historical comparison | passed | Independent synthetic signal, separate calibration findings, no false clean, witness replay and retained checkpoint. No historical exploit attempted. |
| Bounded pre-disposal checkpoint recovery | passed | Supervisor independently re-runs the classifier on retained facts; a verified over-budget synthetic action is still visible when disposal hangs. |
| Complete evidence streaming and resource lifecycle audit | blocked | Validated pre-disposal checkpoint and final response only; data not sent in time cannot be recovered. Full IPC adversarial/property tests, cleanup audit and broader evidence coverage still required. |
| Maintained application integration | blocked | Only independently inspected synthetic local direct/HTTP fixtures. |
| Public GitHub and npm release | blocked | 1.0 gates not met, and exact npm package publication approval still outstanding. |

Small local reference benchmark: 13.16 ms median, 19.34 ms p95, 30 samples after 10 warmups, Node 24/Linux. Each completed six trials, 12 operations, 24 receipts, and two matched schedules. This is not the full benchmark matrix.

Nothing pushed publicly, published to npm or announced. The user has authorized making the finished repository public on SohailKhan0525 after verification.

Additional details: [data-format version and evidence](release-evidence.json), [trust boundary](scope.md), [research refresh](research-refresh.md).

## Private GitHub verification

Run [#2](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47185897856), commit `9d0cd04fae2f11e485fe59128e6edbf85fb70fbc`: all 59 tests and installed-package smoke checks passed in all nine jobs. No skips were reported. Each platform ran Node 22.23.5, 24.23.0, and 26.14.0 on Linux x64, Windows x64, and macOS arm64. Run #1 caught a macOS/Node 26 log-truncation failure; #2 includes the worker log-flush fix.

This was a dev artifact, not the release artifact. The Windows tarballs shared one SHA-512 integrity value; the Linux and macOS tarballs shared a different one. The next run checks whether normalizing Git checkout line endings removes that difference. The next source also adds a cancellation cleanup test and 32 independently enumerated scheduler tapes; those additions passed a 61-test local Linux run. One exact 1.0 tarball still needs verification on each supported platform.

Run [#3](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47186372303), commit `5fdf39664b2810a5fb778df00d1c5fc35c5e4233`: all 61 tests and packed consumer checks passed in all nine jobs. Each runner packed byte-identical dev.2 archives, verified by npm's matching SHA-512 integrity. The matching locally packed archive has SHA-256 `c4cb14554f9b2e1e6b9608425c91cba525b46bcd814fb2c2dffc8da511b46778`. This verifies reproducibility for the tested development commit, not 1.0.

The consumer check can also accept the exact candidate: `node scripts/consumer-check.mjs --tarball ./package.tgz --sha256 <64-lowercase-hex>`. This path checks the digest, inspects the file without scripts or network and installs that same verified copy. On Linux, the matching dev archive passed and an incorrect digest was rejected before installation.

## Checkpoint retention and measured benchmarks

The worker now emits a bounded positive-evidence checkpoint before drain as well as before disposal. The supervisor still independently classifies the observed facts. A stalled drain does not erase a previously observed direct finding or become paired-world proof. No complete live evidence stream, acknowledged delivery, or Windows process-tree guarantee is claimed.

Reproduce with `pnpm build && node bench/verification.mjs`. Raw samples and work counts: [Linux benchmark run](../bench/recorded-linux-node24.json).

Host: v24.22.3; linux/x64; AMD EPYC 9V74 80-Core Processor; 10 warm-ups and 30 measured samples per workload.

| Workload | Median (ms) | p95 (ms) |
| --- | ---: | ---: |
| small manifest validation | 0.34 | 1.01 |
| 16 scenarios × 32 operations validation | 7.84 | 36.94 |
| direct receipt classifier at 32 operations / 4096 receipts | 40.48 | 91.12 |
| synthetic projection regression and reduction | 26.22 | 30.32 |
| replay one synthetic projection regression | 7.87 | 8.99 |

The receipt classifier is not the full suite/pair comparator. Omitted receipt control fails as expected. These are synthetic component measurements, not HTTP overhead, memory-lifecycle, or maintained-integration evidence.

## Matched receiver measurements

Reproduce with `pnpm build && node bench/receiver-comparison.mjs`. [Raw data and all phases](../bench/recorded-receiver-linux-node24.json). Both modes performed 16 writes per sample, verified both final rows, and sealed 32 receipts. The comparison changes only the receipt consumer (discard versus validate and retain); it does not estimate full harness or HTTP network overhead. Setup, drain, and disposal are measured separately.

| Receiver | Receipt consumer | Write phase median (ms) | p95 (ms) | Drain median (ms) |
| --- | --- | ---: | ---: | ---: |
| memory | discard | 0.050 | 0.216 | 0.012 |
| memory | collect | 1.237 | 2.084 | 0.021 |
| http | discard | 9.510 | 15.258 | 0.027 |
| http | collect | 10.892 | 16.146 | 0.028 |

A separate test verifies 100 owned loopback sockets close and their state disposal runs only once per fixture. This does not prove absence of heap growth, verify all OS process trees, or finish release verification.
