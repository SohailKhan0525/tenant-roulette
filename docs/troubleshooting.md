# Troubleshooting and compatibility

## The test returns exit 4

Exit 4 is deliberately not a pass. Look at the report rather than raising a
timeout first.

| What you see | What to check |
| --- | --- |
| Required calibration evidence is incomplete | Each declared surface needs a matching, scoped control. A missing-observation control can pass while coverage stays incomplete. |
| A diagnostic with `WORKER_DEADLINE` | No final report arrived. Do not infer completed counts. Reproduce with a smaller `--max-schedules` on the shipped fixture and inspect the selected fixture's drain or disposal path. |
| `LIMIT_REACHED` and a coverage summary | A bounded subset was processed. Keep the report marked incomplete; use the reported counts to see which work was admitted. |
| `DISPATCH_MISMATCH` | Check the credential observed at ingress against the declared operation. Do not relabel the observation or treat an adapter dispatch discrepancy as an application violation. |
| `REPLAY_MISMATCH` | Restore the original suite identity, plan, runtime and semantics. A witness cannot select another executable. |
| `OBSERVER_GAP` or `DRAIN_INCOMPLETE` | Inspect the independent receiver, final readback, and owned work still active. A returned success status is not a commitment receipt. |

If you need to provide a reproducer, use your own synthetic fixture and
start with the smallest schedule that performs the failing work. Do not
include production data, live credentials, or a raw sensitive report.
[Security](../SECURITY.md) has the private reporting guidance.

## Migration and version policy

- The current private versions are development versions. Their artifacts and
  behavior are not a stable 1.0 migration baseline.
- Verify the exact installed npm version via `tenant-roulette --version`.
  Archive the package digest, the tested runtime, the selected local suite
  commit and the bounded sample report together when maintaining a fixture.
- Changes to verdict meaning, required observations, canonical projections,
  replay decisions, or accepted report syntax need explicit review. Do not
  bump a version merely to make an incompatible witness appear usable.
- No automatic cross-version witness migration is provided. Replay should
  accept compatible evidence or reject it clearly. Keep an environment that
  can reproduce the original artifact when historical replay matters.
- Check [release gates](release-gates.md) before describing development
  behavior as production-ready.
