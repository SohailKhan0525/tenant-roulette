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
