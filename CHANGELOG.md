# Changelog

## Unreleased (private development)

- Added the bounded Node.js SDK and CLI for inspecting controlled synthetic
  fixtures through direct calls and an owned loopback HTTP adapter. Reports
  distinguish direct findings, incomplete evidence, invalid input and cancellation.
- Added seeded cooperative scheduling, paired-world comparison, data-only
  reports and witnesses, and exact replay identity checks.
- Added independently rechecked worker setup and recovery checkpoints. A completed
  first invocation can be recovered in supported local trials if the worker
  exits during a later invocation. Unsent evidence, unverified drain and complete
  paired coverage cannot be inferred.
- Added CLI deadline handling that reserves time for a validated partial report
  without extending the hard deadline. Verified release of owned worker
  processes and listeners in development CI.
- Added the shipped calibration example with 32 synthetic controls covering
  both actor directions and supported transports. All included controls match
  their expected behavior. An expected observation gap is not independent
  proof; the current development engine intentionally reports incomplete
  effect coverage until sink-specific proof is available.
- Added scoped local integration evidence from pinned Kanboard and Better Auth
  examples, reproducible development packaging, clean offline installation and
  TypeScript consumer checks. Coverage is bounded to the recorded fixtures.

No production version has been released. [Remaining 1.0 requirements](docs/release-gates.md)
and [executed development evidence](docs/release-evidence.md) are separate from
publication status. No future compatibility commitment is implied by this
development history.
