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
