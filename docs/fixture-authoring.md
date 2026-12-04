# Author a controlled fixture

Begin with the checked-in `examples/local-suite.mjs`. A fixture is a trusted
local module with fresh, synthetic state. Model a small behavior explicitly
before adding a framework or a second effect sink.

1. Declare actors, operations, exact acceptable owners, and the expected
   attempt and commit ranges. Keep this plan outside the service's
   authorization context and independent of any observation it produces.
2. Define baseline and variant worlds. Change only declared variant data
   and keep the protected actor's public/own data identical. Use an exact
   requester-view projection, not a comparison of whole raw response objects.
3. For each invocation, record the credential actually presented at ingress.
   Observe effect authority, target owner and effect stage separately at the
   receiver. An ingress success, claimed tenant field, or callback request is
   not proof of a committed effect.
4. Use `createFunctionFixture` from the root module or
   `createLoopbackHttpFixture` from `/node-http`. Bind receipts to the
   operation at the controlled receiver. Reserve fixture-server ports
   dynamically and do not connect to a service outside the fixture.
5. Independently preflight initial state and read state after the receiver
   drains. The actual row identity, owner, state and receipt watermark are more
   useful than reconstructing a snapshot from expected operations. Track all
   owned work, and dispose resources after the trial.
6. Include both actor directions and healthy, non-vacuous controls.
   Verify that the same ordinary workload and resulting state hold when
   observation is removed. A dropped or otherwise unverified observation
   must not be counted as a clean result.

The TypeScript API is ESM. Use `defineIsolationSuite` to validate a suite,
`runIsolationSuite` to obtain a typed report, `validateIsolationReport` for
inert report data, and `parseReplayWitness` for inert witness data. CommonJS
callers can use `await import('@unhinged-labs/tenant-roulette')`. The exported
schema subpaths are `/schemas/manifest`, `/schemas/report`,
`/schemas/witness`, and `/schemas/controlled-sink-state`.

A real maintained application may require its own credential observer, receiver
binding, persistent state readback, and drain coordination. The scoped local
[Kanboard fixture](../fixtures/kanboard/README.md) records actual private-project
updates and its limits; it does not establish coverage for all paths or a
production deployment. See [scope](scope.md) and [release gates](release-gates.md).

For a `read` or `write` rule on the sink named `store`, optional
`allowedRecordKeys` restricts attempted and committed receiver receipts to
exact matches of `data.key`. Supply 1–128 distinct nonempty strings of at
most 256 UTF-8 bytes each. A missing, empty, or non-string key leaves an observer gap.
An observed key outside the list yields `FORBIDDEN_EFFECT`. Omitting the
field preserves owner-based matching. This rule grades observations and
does not participate in request routing or service authorization.
