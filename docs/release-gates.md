# 1.0 review checklist

**Not a release candidate.** The public repository contains the development build is `0.0.0-dev.2`.
The tested development archive is not a proposed registry artifact. Use
[release evidence](release-evidence.md) for executed reports and dates.

| Gate | What has been verified | What remains before 1.0 |
| --- | --- | --- |
| Protocol, API, schemas | Direct-call and owned loopback fixtures, typed SDK, CLI, and closed data schema tests. | Review the precise contract against the full profile, including interrupted-run evidence and coverage. |
| Calibration and observer effects | Built-in synthetic controls and matched observer-on/off tests; scoped Better Auth and Kanboard runs; four protected-actor response projections in the installed canonical example. | Close ingress, correlation, and store-effect calibration. Document the incomplete changed-actor projections and verify the final build with negative controls. |
| Historical regression expectation | The owner-approved synthetic replacement exercises the intended defensive reporting property without running the historical reproduction. | Document the substitute outcome explicitly; do not claim the historical pair ran. |
| Replay and reduction | Synthetic identity, schedule, seed, and replay tests. | Review failure-family preservation across the complete final test corpus. |
| Process lifecycle and limits | Cross-platform recovery of one owned operation, total deadlines, bounded IPC, and verified Linux exit and port release for both owned workers. | Cross-platform verification of the strengthened deadline test. No arbitrary descendant containment or general sandbox claim. |
| Resource limits and privacy | Redaction, path, bounded JSON, bounded IPC, and owned loopback tests. | Complete and record the release-limit test matrix, including aggregate caps and lifecycle growth. |
| Cross-platform build | [Run #40](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47384452901) verified one exact development archive in all nine jobs. | The exact candidate, not just the development source, must be verified on all supported cells. |
| Benchmarks | Linux component, matched receiver, and CLI demo samples with completed-work assertions. | Finish the full benchmark checklist and document any revised targets. Run #17 returned bounded reports on all nine jobs; not all planned schedules completed. |
| Artifacts and types | Two clean identical development packs, per-file digests, offline consumers, TypeScript 5.9.3 and 7.0.2 on Linux. | Run the full checks again for the exact candidate and verify the owner-approved artifact. |
| Dependencies and documentation | No runtime dependencies; existing license, scope, contributor, security, test and fixture docs. | Complete the dependency and documentation review, changelog, guides, and truthful support policy before release. |
| Maintained integration | Pinned, unchanged Kanboard, distinct private projects and normal authorized edits; separate state readback. Better Auth scoped checks add independent evidence. | Record known integration limits and do not claim production-wide security or outside maintainer adoption. |
| Scope and metadata | The owner made `SohailKhan0525/tenant-roulette` public on 2026-12-04. | Verify npm scope ownership and authorized publisher, release metadata, and a real private reporting channel. |
| Publication | GitHub is public; no release tag, staged publication, or npm release has been verified. | Present exact package name, 1.0.0 version, source commit and archive SHA-256 for owner approval after the engineering gates. |

## Earlier default CLI budget observation

Using the development source from `44164eba849afb1251343ed8607120ee39eff7bf`,
Linux x64 and Node 24.22.3:

```sh
node dist/cli.js check examples/local-suite.mjs --seed 1 --json
```

One measured run returned exit 4 and `WORKER_DEADLINE` after 120.175 seconds
wall-clock. It returned no final coverage summary. No completed operation count
can be inferred from that output. The run overlapped other work on the same
host and is a deadline observation, not a default latency estimate. The
documented `--max-schedules 1` example is the measured smaller path.

## Review order

1. Finish and test the outstanding engineering work with controlled fixtures.
2. Build and inspect the exact 1.0 review archive and collect fresh evidence.
3. Ask the owner to approve the exact publication, including verified scope.
4. After approval, verify GitHub visibility and npm publication separately.
