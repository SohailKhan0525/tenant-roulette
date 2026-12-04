# tenant-roulette: development verification

**Development only; not 1.0 or release ready.** Version 0.0.0-dev.2. An earlier Linux smoke archive has SHA-256 `fc7ecb185b94492d35ab1c556f39ab11c7ca74923b877c8499379f0fcd97ea0d`.

| Requirement | State | Evidence |
|---|---|---|
| Earlier Linux tests | passed | 84/84 on Node 24.22.3 x64, including the post-checkpoint log-limit case. |
| Cross-platform development matrix | passed for tested development source | [Run #40](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47384452901) passed all nine development jobs. The exact 1.0 candidate remains unbuilt. |
| Packed consumer | passed for development | The earlier exact 86-file archive installed offline on Linux. ESM, CJS dynamic import, types, schemas, CLI and example passed. |
| Fresh supervised process per trial | passed on Linux | Fresh state, source mismatch, watchdog and cancellation tested. |
| Owner-approved substitute for historical comparison | passed on Linux | Independent synthetic control, calibration, witness replay and retained observations. No historical exploit attempted. |
| Positive checkpoints before drain and disposal | passed on Linux | The worker waits until the supervisor validates and acknowledges each checkpoint before resuming. |
| Evidence streaming and lifecycle | incomplete | Bounded setup and pre-drain or pre-dispose checkpoints are not a complete event stream. Broader evidence coverage and Windows process-tree verification are still required. |
| Maintained application integration | bounded evidence | Kanboard v1.2.58 verified real private-project ownership and ordinary edits; production coverage and full calibration remain open. |
| GitHub and npm release | public source, npm unpublished | The owner made GitHub public on December 4. Exact 1.0 verification and npm publication approval are outstanding. |

Small local reference benchmark: 13.16 ms median, 19.34 ms p95, 30 samples after 10 warmups, Node 24/Linux. Each completed six trials, 12 operations, 24 receipts, and two matched schedules. This is not the full benchmark matrix.

The public GitHub source is a development build. No version has been published to npm or announced.

Additional details: [historical machine-readable verification](release-evidence.json), [trust boundary](scope.md), [research refresh](research-refresh.md).

## Private GitHub verification

Run [#2](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47185897856), commit `9d0cd04fae2f11e485fe59128e6edbf85fb70fbc`: all 59 tests and installed-package smoke checks passed in all nine jobs. No skips were reported. Each platform ran Node 22.23.5, 24.23.0, and 26.14.0 on Linux x64, Windows x64, and macOS arm64. Run #1 caught a macOS/Node 26 log-truncation failure; #2 includes the worker log-flush fix.

This was a dev artifact, not the release artifact. The Windows tarballs shared one SHA-512 integrity value; the Linux and macOS tarballs shared a different one. The next run checks whether normalizing Git checkout line endings removes that difference. The next source also adds a cancellation cleanup test and 32 independently enumerated scheduler tapes; those additions passed a 61-test local Linux run. One exact 1.0 tarball still needs verification on each supported platform.

Run [#3](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47186372303), commit `5fdf39664b2810a5fb778df00d1c5fc35c5e4233`: all 61 tests and packed consumer checks passed in all nine jobs. Each runner packed byte-identical dev.2 archives, verified by npm's matching SHA-512 integrity. The matching locally packed archive has SHA-256 `c4cb14554f9b2e1e6b9608425c91cba525b46bcd814fb2c2dffc8da511b46778`. This verifies reproducibility for the tested development commit, not 1.0.

The consumer check can also accept the exact candidate: `node scripts/consumer-check.mjs --tarball ./package.tgz --sha256 <64-lowercase-hex>`. This path checks the digest, inspects the file without scripts or network and installs that same verified copy. On Linux, the matching dev archive passed and an incorrect digest was rejected before installation.

Run [#4](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47305294027), commit `f0f5b3587d7ec290e0aabda546d6196d6ce48844`, passed all nine jobs. Linux x64 and macOS arm64 passed 74 tests each; Windows x64 passed 73 per job with one intentional skip for POSIX `SIGTERM`. Versions were Node 22.23.5, 24.23.0, and 26.14.0 on each platform. Every job built and installed the identical earlier 86-file development archive with SHA-256 `f36e5e7c8bd336fcace7919b583089e2612721702b662e6e9b384df6edc130b7`. The identical observed digest does not establish a final release or Windows descendant-process cleanup.

## Checkpoint retention and measured benchmarks

The worker now emits a bounded positive-evidence checkpoint before drain as well as before disposal. The supervisor still independently classifies the observed facts. A stalled drain does not erase a previously observed direct finding or become paired-world proof. Checkpoint acceptance is acknowledged in memory on Linux; the worker does not proceed to drain or disposal until it receives the expected one-byte acknowledgement. A test withholds each acknowledgement and verifies that the corresponding fixture phase has not begun. Framing delivers the same complete prefix irrespective of OS chunk boundaries at the byte limit. This does not claim a complete live evidence stream, durable delivery, or Windows process-tree cleanup.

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

## Checkpoint cleanup and pack reproducibility

A separate Codex Cloud run found that a pending filesystem read could keep the trial worker alive when the supervisor withheld its last acknowledgment. The worker now uses a closable pipe reader. Local regression coverage includes accepted, absent, incorrect and closed-pipe acknowledgments, and signal cancellation on Linux. The POSIX signal case is intentionally skipped on Windows; it does not establish Windows cancellation or process-tree behavior.

With a normal `0022` umask, the earlier exact development archive installed and passed the local consumer checks. Codex Cloud's checkout under `0077` created regular files with mode `0600`, changing the archive digest without changing source bytes. On the earlier development build, packing a private staging copy with normalized regular file permissions reproduced the expected digest. Run #4 later reproduced this development archive across all nine jobs. The exact 1.0 artifact has not been verified.

## Additional release checks

Two new checks execute the actual CLI and trial supervisor. The first verifies that
the package reaps its own direct child after timeout and caller cancellation.
The second generates a report with an embedded witness and inspects command output,
written artifacts and the explanation for fixture-private strings and local paths.
Neither test establishes Windows descendant-process containment or guarantees
that structured evidence can never disclose information.

The public npm registry returned not found for both
`@unhinged-labs/tenant-roulette` and `@unhinged-labs-tools/tenant-roulette`.
That is not a grant to either scope; verify ownership and publish permissions
without exposing credentials before any approved release.
- Package version remains `0.0.0-dev.2`.
- No publish, staged publish, public repository or announcement was made.


## Suite-level cancellation

The CLI now requests cancellation through a separate pipe before forcibly stopping
the suite worker on a deadline or interrupt. That gives the suite worker a bounded
window to reap its own active trial process without relying on Windows delivering
a catchable SIGTERM. The regression test starts an actual owned trial worker and
verifies its PID no longer exists after the suite deadline. It passed on Linux.
The 86-file development archive with the new channel passed the exact-digest
offline consumer check there. Run #5 verified this test on macOS, Windows and Linux. Arbitrary unmanaged
descendants are not covered.


## Maintained example: Flaskr author-owned updates

The opt-in [Flaskr fixture](../fixtures/flaskr/README.md) uses an unchanged
Pallets tutorial checkout at commit `22d924701a6ae2e4cd01e9a15bbaf3946094af65`.
An independent Linux rerun passed all three integration tests. Stock local
HTTP routes performed the same authorized operations with and without
observation; independent read-only SQLite queries matched stored owner,
title and body. The CLI completed six trials, 12 operations and 24 receipts,
and returned `inconclusive` because this fixture has no calibration corpus.
This supports a bounded author-ownership example. It does not establish
production multi-tenancy, observer-failure equivalence or an application
security result. Neither Python nor Flask is in the published npm archive.

## GitHub Actions run #5

[Run #5](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47308644829)
at `2d884df0d09955838bcc26b17993c56ad4c6b59c` passed all nine GitHub jobs.
Linux x64 and macOS arm64 passed 77 tests per job; Windows x64 passed 76 with
one intentional POSIX-signal skip. All platforms used Node 22.23.5, 24.23.0,
and 26.14.0, installed the 86-file development pack offline, and matched
SHA-256 `e7fe71edfe838a721e2a2825b9ee2a00ff053098147a8d614385e3a584d606e0`.
This is not verification of the exact 1.0 artifact.

## Maintained library boundary: Better Auth organizations

The opt-in [Better Auth fixture](../fixtures/better-auth-org/README.md) pins
MIT-licensed Better Auth `1.7.29`; it invokes the stock organization update
handler with two distinct real sessions and persisted owner memberships.
Independent read-only SQLite checks verified stored organization changes and
unchanged membership relationships. Observer-on and observer-off requests
gave equivalent ordinary responses and rows. A fixture-only throwing hook
is counted out of band and does not stop the authorized update.

The isolated CLI runs two paired scenarios, normally completing six trials
and recording 12 ordinary operations and 24 receipts. It correctly remains
inconclusive without a calibration corpus. One initial repeat also recorded
two incomplete trials; no green gate is inferred from the subsequent
successful repetitions. This is a locally authored fixture against a
maintained library, not an independently maintained full application. It
does not establish production coverage or tenant confidentiality and does
not exercise failing journal writes or concurrency.

An optional limited Better Auth calibration run uses the same ordinary
organization writes and four controls (two healthy, two with intentionally
unattributed fixture receipts). Both omission controls reported
`UNATTRIBUTED_EFFECT` and inconclusive, and both healthy controls reported
no violation. The overall suite remained inconclusive, as the remaining
required coverage is not provided. Ten trials and twenty operations ran.

## Evidence recovery boundary

A local regression repeats the same three ordinary writes to their own records
and ends the worker at two different points. If it exits before sending the
pre-drain checkpoint, the supervisor neither invents a finding nor recovers
the unsent receipts. Verified early setup, when sent, is separate. If it exits during drain, the validated checkpoint retains
six receipts and the directly evidenced excess write finding. The final
snapshot is still absent and disposal remains unknown. This verifies that
limited boundary; it does not establish event-by-event streaming, persistent
recovery after supervisor exit, or paired-world proof after interruption.

## Bounded early setup retention

The CLI now supplies an expected synthetic world digest and expected inspector
identities. Before starting fixture operations, the worker can send a bounded
readback snapshot. The supervisor checks the envelope, expected world digest,
zero receipt watermarks and inspector sources before acknowledging the frame.
The optional send waits for at most 200 ms outside any fixture callback.
On worker exit an accepted frame preserves only verified setup: it supplies
no operation receipts, final snapshot, or clean verdict. The existing supervisor
also independently verifies the retained snapshot against the selected world.
Tests verify both recovery after a worker exits at its first invocation and
rejection of a snapshot for the wrong expected world. Oversized or unsent setup
messages are not retained. The new 86-file development archive installed offline
on Linux. Run #6 verified this revision across the OS matrix. It does not stream
individual operations or provide durable supervisor recovery.

## Matched setup-frame overhead

[Benchmark](../bench/setup-frame-benchmark.mjs) and [raw paired timings](../bench/setup-frame-samples.jsonl) were collected for private code commit `fb009475cce8c77f65d438f25d2c159b6f529293` on Linux x64, Node 24.22.3. Reproduce from the repository root using `pnpm build && node bench/setup-frame-benchmark.mjs`. Each fixture used six warm-up pairs and 40 measured pairs with alternating order, two ordinary authorized writes, a fresh worker per arm, and the same seed and schedule. Every pair's returned data matched.

| Fixture | Median without | Median with | Median within-pair change | 95% paired bootstrap interval |
| --- | ---: | ---: | ---: | ---: |
| In-memory example | 85.73 ms | 86.50 ms | −1.31 ms | −2.77 to +2.16 ms |
| SQLite notes | 65.95 ms | 67.44 ms | +1.24 ms | −0.63 to +2.52 ms |

The interval resamples the 40 within-pair differences 25,000 times and uses empirical 2.5% and 97.5% quantiles (Python Random seed 1). Both intervals include zero. This measurement did not resolve a consistent small effect above fresh-process timing variation on this one host. It excludes computing the expected world digest before a trial and does not measure near-cap snapshots or large schedules.

## GitHub Actions run #6

[Run #6](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47312238494) at private commit `80e28ac551b59654f2f3538c06ceaa95a5b471d3` passed all nine standard jobs. Linux x64 and macOS arm64 passed all 82 tests per job; Windows x64 passed 81 with the intentional POSIX-signal skip. The setup recovery test ran on all nine jobs. All jobs installed their 86-file development package offline and matched the expected SHA-256 `9525ff0e64acddaeb37b4322893e190923929857210af668aa7e7f9e3a3558d1`. This is not an exact 1.0 package result.

Independent application attempts: the pinned Payload example did not install with its frozen lockfile. Official Gitea and Forgejo vendor-signature requests were unavailable, so no binary was executed and no app behavior was inferred. These are separate from the successful maintained-library and author-ownership fixtures above.

## Maintained application: Kanboard private projects

The pinned [Kanboard integration](../fixtures/kanboard/README.md) ran the
unmodified v1.2.58 application against a private SQLite store on loopback.
Two ordinary accounts, neither an application administrator, each managed
one private project. Only ordinary own-project task edits were performed.
Independent readback confirmed task content, private-project ownership and
stored membership after each successful request. The observed and
unobserved runs produced the same outcomes and rows.

The independent Linux reproduction completed two integration tests. The
isolated CLI exercised both project directions: two schedules, six trials,
12 operations and 24 receipts, zero incomplete trials. The suite verdict
remains inconclusive without a full calibration corpus. This supports a
maintained real application in the bounded workflow above, not a broad
tenant confidentiality, concurrent observer, or application-security claim.
The fixture adds no npm runtime dependency or distributable content.

## Completed-schedule recovery before drain

The supervisor now accepts a bounded checkpoint for completed ordinary operations
even when none produced a direct finding. It checks the scenario digest, operation
and response identifiers, decision tape, and accepted setup where required. An
acknowledgment is attempted outside fixture callbacks using the existing time and
byte limits. If a worker exits during drain, accepted operations and receipts can
be reported, but final state, drain and disposal cannot be inferred. If the worker
exits inside an operation before sending the checkpoint, no unsent receipts can
be reported. A Linux CLI regression retained 12 completed operations and 24
receipts across six incomplete trials and reported zero completed paired schedules.
This is in-memory recovery at a phase boundary, not continuous or durable capture.


Run [#7](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47314480742)
caught a macOS/Node 24 race in which a checkpoint arrived before an oversized
private log hit the limit. The recovery path incorrectly added an unrelated
fixture error beside the limit reason. It now keeps the actual stop diagnostic
and removes redundant generic diagnostics. A new test makes the log overflow
after the checkpoint is acknowledged and verifies retained operations, missing
final state, the exact limit reason and absence of leaked log content. Linux
passed all 84 tests and the exact packed consumer smoke. This does not advance
the published version.

[Run #8](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47314810619)
verified the log-limit fix at private commit `f278015fd7c264ecb4464ea38628af025ee5c45e`.
All nine jobs matched that development archive checksum and installed the same
bytes. Linux/macOS passed 84 tests per job; Windows passed 83 and skipped
the POSIX signal test.

## Approved-plan binding for recovery

Positive-evidence checkpoints now carry the exact approved scenario digest.
The supervisor validates the decision prefix and rejects ordinary fixture
receipts attributed to operations whose dispatch is absent. A replay prefix
must match the selected replay; final paired proof still requires a full
execution. Regression coverage verifies that the parent independently rejects
an unsupported claimed finding and that an exit inside a later operation
still cannot recover earlier operations that were never transmitted.
No new frame type, callback waits, or partial-operation transport was added.
The updated development archive passed 86 Linux tests and exact offline consumer
verification (SHA-256 `6e4ee4b343e5ec51d494828ef3becda36527f6a7950a0a84bbfe02875a5e57b3`).

## Installed declaration and CLI verification

The supported TypeScript consumer floor is **5.9.3** for the documented NodeNext
and ES2022 setup. The [npm registry's latest compiler](https://registry.npmjs.org/typescript/latest)
was 7.0.2 at this check. Linux x64, Node 24.22.3, independently installed 7.0.2
with scripts disabled in a temporary directory. The same strict external consumer
compiled using both 5.9.3 and 7.0.2, with no casts or workspace package import.
It creates a typed controlled sink record and passes it through a world and
a state snapshot. The test also exercises the fixture subpath through ESM and
CommonJS dynamic import, checks 26 portable relative source maps, and invokes
the installed npm command offline to confirm its version.

Use `TENANT_ROULETTE_EXTRA_TSC=/absolute/path/to/pinned/typescript/bin/tsc`
with `node scripts/consumer-check.mjs --tarball ./package.tgz --sha256 <digest>`
to add the release reviewer's independently installed compiler. The default
check always verifies 5.9.3. This evidence is for the development archive
with SHA-256 `6e4ee4b343e5ec51d494828ef3becda36527f6a7950a0a84bbfe02875a5e57b3`;
rerun against the exact final archive. The additional compiler is neither a
package runtime dependency nor part of the distributable archive.

## Recovery between ordinary invocations

A subject worker with verified setup may offer one observation snapshot when its
first invocation has settled and no invocation or cooperative checkpoint is
active. It waits outside fixture callbacks for a bounded acknowledgment before
continuing. The supervisor checks the selected definition, explicit settled ID,
decision prefix, response, ingress, and operation binding. Recovery undergoes
parent adjudication and still lacks drain, disposal, and final-state evidence.

Setup and the optional snapshot share 131072 wire bytes including both newline
delimiters. The stream admits at most five records. Both later checkpoints and
the final result retain their previous capacities and the aggregate wire cap is
unchanged. The worker skips a snapshot that cannot fit alongside setup. A valid
envelope with a rejected optional payload gets a negative acknowledgment and
does not replace retained evidence. Envelope and framing errors remain fatal.
Concurrent invocations, calibration, and exits before transmission have no new
recovery guarantee. The acknowledgment wait counts against the trial deadline.

## Recovery build and repeatable packaging

[Run #9](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47318374655)
verified private commit `44164eba849afb1251343ed8607120ee39eff7bf` on all nine
OS/Node combinations. Eighty-nine tests passed per Linux and macOS job, and 88
per Windows job with the intended POSIX cancellation test skipped. The new
settled-operation recovery test passed everywhere. All nine jobs installed the
same 86-file development archive offline.

The same tree was separately extracted into two clean Linux x64 directories
(Node 24.22.3, pnpm 11.25.0, npm 11.19.1, umask 022), installed with
`pnpm install --frozen-lockfile --ignore-scripts`, built with `pnpm build`,
and packed with `npm pack --ignore-scripts --json`. The first offline
dependency-install attempt did not have pnpm registry policy metadata, so the
successful builds refreshed that metadata; installation scripts remained
disabled. Both archives were 187175 bytes and compared byte-for-byte equal,
with SHA-256 `25b8c94ce17137503af1892c70222ebc5d1c1e2a4f76bd2692bf3a0089b078b4`.
[Per-file SHA-256 inventory](dev-pack-per-file-sha256.json) covers all 86
unpacked files, including runtime JavaScript, declarations, schemas and package
metadata. These are development artifacts, not evidence for a final 1.0 archive.

## CLI deadline cleanup and measured small demo

An owned synthetic test fixture records the controller and trial worker PIDs
and two ephemeral listeners on `127.0.0.1`. The CLI deadline returned with
`WORKER_DEADLINE` and exit 4. Both workers were gone and both exact ports
could immediately be rebound. This check passed on Linux x64, Node 24.22.3
in 3.73 seconds. It tests only the runner's owned controller/trial processes
and their listeners. The separate POSIX signal test remains intentionally
skipped on Windows; the enhanced deadline test still needs its own matrix.

[Raw small-demo run](../bench/recorded-cli-small-linux-node24.json):
`node bench/cli-demo.mjs` runs the shipped example through the real CLI with
seed 1 and one schedule per direction. After two warmups, ten measured runs
had a median of 1.527 seconds and p95 of 1.806 seconds on the recorded
Linux/Node host. Every sample checked six trials, 12 operations, 24 receipts,
two completed schedules, zero incomplete trials and the expected inconclusive
calibration verdict. The negative control rejects omitted work. This measures
the end-to-end CLI path, not application latency or nine-platform performance.

## Deadline cleanup matrix and cooperative default demo

[Run #10](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47322318060)
at `e4ea79a396a0710042ee35704222cff3f87d6981` passed the two-worker and
two-listener deadline test on all nine cells and installed the same development
archive as run #9. Linux/macOS passed 89 tests per job; Windows passed 88 with
the unrelated POSIX signal test intentionally skipped.

The next revision stops admitting new CLI check trials early enough to reserve
20% of the suite budget, capped at two seconds, for the active trial to finish
and the report to arrive. It does not extend the parent watchdog. A blocked
trial can still return only a deadline diagnostic. Using the shipped example
at seed 1 and default limits, the patched Linux x64 Node 24.22.3 run returned
a validated inconclusive report in 118.239 seconds: 192 of 200 planned
schedules, 576 finished trials, 1,152 operations, 2,304 receipts. It returned
exit 4 and `LIMIT_REACHED`, not full coverage. These are the counts of one
measured run, not guaranteed throughput or a cross-platform performance claim.
`node bench/cli-demo.mjs --default` records a comparable attempt. A reduced
budget regression checks report totals against trials and coverage, while the
stuck-listener test still exercises watchdog cleanup.

## Shipped calibration example

The CLI executes the packaged `examples/calibration-suite.mjs` in both
actor directions with the direct adapter and the owned loopback HTTP adapter.
For each of four scenarios, the included controls compare the normal
own-record workload with the same workload when a synthetic observation is
unattributed. Both operations settled in every control. All eight controls
matched their configured expectations, but missing calibration categories
left every applicable surface incomplete and the overall result inconclusive.

Reproduce after building: `node dist/cli.js check examples/calibration-suite.mjs --seed 1 --max-schedules 1 --json`.
Four planned schedules completed on Linux x64 Node 24.22.3, with 20 total
trials, 40 observed operations, 64 attributed receipts, four intentionally
incomplete control trials and zero invalid trials. The offline consumer
test executes the example from inside the installed development tarball.
The controls are synthetic observations from owned fixtures, not a production
audit or evidence of full per-surface calibration.

## Expanded synthetic calibration

The shipped example now runs six control types in each of the four scenarios.
Twenty-four controls matched their expectations. The ordinary writes and
receiver state were unchanged in direct-call and owned loopback HTTP fixtures,
verified by the matched-control regression in both worlds. The controls use
only synthetic copied metadata, missing observations, and canned projection
outputs; they do not change real authorization or read another record.

The Linux CLI completed 4/4 planned schedules, 44 trials, 88 observed
operations, and 140 attributed receipts, with 12 incomplete control trials and
zero invalid trials. The overall verdict remained inconclusive. Correlation
and each direction's protected response reached coverage in the example;
authority, receiver timing and the unprotected response within each direction
did not. Those remain open rather than being inferred from adjacent controls.

## Synthetic receiver calibration

[Run #13](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47329073289)
verified the preceding 24-control development archive in nine clean installs.
The next revision adds two synthetic receiver controls per scenario. One
alters only an observed receiver-authority label. The other delivers copies of
already issued observations during drain, after ordinary invocations settle.
Neither changes the request credential, the application's own-record writes,
or the final state. The equivalence test compares outcomes, ingress, initial
readback, final records and drain behavior in both worlds.

On Linux, all 32 controls matched expectations. The CLI recorded 4/4 planned
schedules, 52 trials, 104 operations and 172 attributed receipts. The receiver,
correlation and protected projection rows were complete in the four example
scenarios as reported by the then-current checker. The receiver label overstated
coverage: a gap-only bypass control cannot verify receiver completeness. The
ingress and opposite-response rows also remain incomplete. Changing
an ingress observation alone did not satisfy the currently required
receiver-authority code; changing a projection outside the protected view
did not produce paired evidence. These negative results are not counted as
calibration. The overall report remains inconclusive, with zero subject
violations.

## Fail-closed sink coverage

An expected missing-observation control can pass its test by detecting the
gap, but it cannot establish complete receiver coverage. The current protocol
does not carry an independently verifiable, sink-specific bypass capability.
Accordingly this development build marks all declared effect surfaces as
incomplete. This is an interim restriction, not completion of the independent
readback gate. No overall clean verdict is available for a suite with these
sinks until that gate can actually be satisfied. Direct independently observed
violations still report as violations. The 32 shipped synthetic controls
continue to pass their expectations and the ordinary demo still executes the
same observable work.

## Controller-owned SQLite acceptance test

A repository-only test verifies the comparison against a control-owned
read-only connection to a private synthetic SQLite attempt. The controller
reconciled both own-record writes and their four journal entries, and separately
detected a known sentinel-cell edit made by the controller after drain. The
edit is not attributed to either invocation. The fixture rejects missing
events, missing seals, malformed tapes and foreign, copied or reused attempt
tokens. This evidence does not enter the package or grant CLI sink coverage:
the production worker path still does not receive an independently attached
inspector. The existing fail-closed behavior remains.

## Repeated in-process lifecycle measurements

`node --expose-gc bench/lifecycle-heap.mjs direct` and
`node --expose-gc bench/lifecycle-heap.mjs loopback` each measured 100 cycles
after 10 warmups on Linux x64, Node 24.22.3. Each cycle verified six finished
trials, 12 operations, 24 receipts, two schedules and no incomplete or invalid
trials. Reports were not retained and samples were taken after explicit GC
every fifth cycle. The median post-GC heap difference between the last five
and first five samples was +254696 bytes for direct and +1038504 bytes for
loopback. Separate 300-cycle runs showed +519584 and +3137248 bytes,
respectively. No TCP server, socket or timeout resource was present at the
sample points. RSS also increased; heap allocator behavior and actual
retention have not been separated. These data do **not** pass the
no-unexplained-growth gate. Investigation is required.
[Raw runs](../bench/recorded-lifecycle-linux-node24.json) include timings,
heap, RSS, and resources for each sampled phase. The benchmark does not
measure arbitrary user fixture process trees or prove absence of transient
resource retention.

## Owned deadlines and residual memory growth

In 100 synthetic loopback cycles, the pre-change process gained 1,300
unreferenced Timeout and AbortSignal objects, one suite timer and 12 request
timers per cycle. The patched measurement showed zero net growth in either
class. These unreferenced timers were not represented in the earlier resource
counter samples. Their owners now release them in `finally`; expiration still
uses TimeoutError and the caller's cancellation remains active.

The replacement regression uses public timer functions, recording exactly
13 long-lived deadlines for the six-trial example, and requires each to be
cleared. A separate test checks that a retained deadline expires with the
expected reason while a released deadline does not abort.

In a second 300-cycle Linux check, the direct heap slope fell from 1,811 to
1,131 bytes/cycle; loopback fell from 11,097 to 1,617 bytes/cycle. This is a
linear fit over the 61 post-GC samples, not an assertion that heap growth
stopped. Both runs verified six trials, 12 operations and 24 receipts per
cycle. The [patched samples](../bench/recorded-owned-deadlines-linux-node24.json)
record unchanged work and the smaller remaining slope. The
no-unexplained-growth release gate is still open.

## Separate SQLite inspector across worker attempts

A repository-only acceptance test now provisions two synthetic databases,
each with its own attempt-bound values, an update journal implemented by
a database trigger, and a controller-owned read-only connection. It runs
two independent trial subprocesses through the CLI's supervisor, verifies
their final receipts, and compares the journal and both stored rows. Missing
receipts, missing seals and swapping evidence between attempts all fail.
The routine SQLite CLI fixture still returns its expected incomplete result
after executing ordinary own-record work.

The independent final read in this check occurs after the worker exits.
That is sufficient for this studied fixture, whose disposal only closes
SQLite, but does not distinguish arbitrary drain-time state from a later
disposal-time change. It does not establish production CLI calibration.
The packaged runtime still does not grant a receiver a complete coverage
claim from the private acceptance fixture.

[Run #15](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47332708254)
passed all nine development jobs for the owned-deadline fix. The timer
ownership and expiration tests passed on Windows as well as Linux and
macOS, with only the separate POSIX cancellation test skipped on Windows.
These jobs tested the timer-fix commit before the new SQLite worker test.

## Residual heap after a quiet interval

Three fresh Linux/Node 24.22.3 loopback processes ran the same 300-cycle
workload using `node --expose-gc bench/lifecycle-heap.mjs loopback 300 --idle-check`.
Each baseline and final sample waited 1.5 seconds and ran the same explicit
GC procedure. Final post-GC heap remained 552736, 559056 and 552760 bytes above
the matched baseline. The [sample series](../bench/recorded-heap-idle-linux-node24.json)
confirms that a quiet interval alone does not consistently explain the
residual growth. Exploratory heap captures showed Node signal-finalization
bookkeeping in some captures but not consistently after idling. Do not infer
that those records account for all remaining retention, and avoid publishing
the raw process heap snapshots. The memory gate remains open.

### Further diagnostics

A same-work, alternate-order local experiment replacing only HTTP signal
composition with disposable listeners did not reduce matched settled heap.
The two stock runs gained 552232 and 548864 bytes; the two experimental
runs gained 563936 and 559904 bytes. No runtime change from that experiment
was retained.

One long normal run gained 694288 settled bytes over 1,000 runs and showed
slower growth after the first few hundred cycles. An exploratory 300-cycle
run with V8 optimization disabled gained 30600 settled bytes with the same
verified work, but took longer per cycle. This is evidence that runtime warmup
and timing may contribute, not proof that all normal retention is explained.
Do not require experimental flags in production. [Raw diagnostic series](../bench/recorded-heap-diagnostics-linux-node24.json).

## Independent SQLite read inside a CLI trial

The opt-in development fixture now provisions an attempt-bound SQLite store
in the CLI controller and holds its own read-only connection. The worker
uses its controller-issued attempt ID. It does not supply an inspection path.
The trial supervisor reads after drain and before disposal, with an
acknowledgment and bounded observation window. The controller compares the
initial rows, final rows and trigger journal to the expected own-record
operations and accepted worker receipts. The reader data itself stays local;
this does not introduce a public artifact schema.

The ordinary fixture completed both directed checks on Linux with six
finished trials, 12 operations and 24 receipts. Stale-attempt or failed
reads kept all executed trials incomplete without erasing observed operations,
receipts or verified disposal. This fixture demonstrates reconciliation of
ordinary committed changes for one synthetic sink, not a qualifying positive
unexplained-change calibration. The coverage gate stays incomplete.
Synchronous code supplied by a trusted fixture can block its own controller;
the outer CLI watchdog still applies, and hard termination can prevent
fixture-owned temporary-directory cleanup.

## Default-demo runners and positive synthetic calibration

In [run #16](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47335365815),
eight measured cells returned real coverage summaries before the 120-second
budget. They completed 110–200 of 200 schedules in 107.546–118.435 seconds.
Windows/Node 26 did not run the benchmark: a repository-only healthy SQLite
acceptance test hit its unrelated 3-second abort. That redundant abort was
removed without changing the asserted verdict or the production limit.
The trial's normal budget and the surrounding child watchdog still bound it.
[Measurements and missing cell](../bench/ci16-default-demo.json) are retained;
the one failed job is not reported as passed.

The repository-only positive calibration now verifies a known, synthetic
controller-owned cell change between independent reads inside an accepted
post-drain observation window. Ordinary subject writes are unchanged.
The local test rejects stale, malformed, unconfirmed and subject-role
evidence. The installed CLI reports the expected inconclusive control
with an observation gap while preserving ordinary subject results.
The generic gap alone still cannot grant complete receiver coverage or
attribute the controller marker to a subject write.

## Verified calibration grading and nine measured defaults

[Run #17](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47336578673)
passed all nine cells for the preceding 93-file development archive. The
previously failing Windows/Node 26 health test passed. All nine default demos
returned coverage summaries: 117–200 of 200 planned schedules in
106.566–118.465 seconds. All overall verdicts remained inconclusive. See
[exact measurements](../bench/ci17-default-demo.json). These are nine single
runs, not cross-platform latency guarantees.

The next revision distinguishes the designated positive SQLite marker control
from the same generic gap diagnostic with no confirmed independent transition.
Only the exact controller-owned synthetic read pair, bound to its trial,
scenario and calibration control, is eligible. Negative CLI checks with
missing, stale, unchanged or corrupted observations fail that control,
even when they produce the same observation-gap finding. No subject trial
earns credit from the marker. The declared effect surface and overall
calibration remain incomplete pending the other required proofs.

## Exact-scoped effect eligibility

A narrowly defined notes scenario now earns one effect-coverage row only with
all four required controls in that same directed scope: healthy committed
work, a timely synthetic forbidden observation, a late synthetic observation,
and the independently confirmed controller marker. The late test delays
observation only, not business writes. An absent or stale marker, a gap-only
diagnosis, duplicate controls, missing control classes, and a late observation
mislabelled as timely all keep the surface incomplete.

The verified Linux case marked `alpha-view/effect:notes` complete, leaving the
other direction and ingress, correlation and response rows incomplete.
The installed CLI therefore still reports overall inconclusive. No production
coverage or historical-vulnerability reproduction is claimed.


[Run #18](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47338707122)
passed all nine jobs at commit `0f0bf1675433828f2c8d7f74391623a0dfd76e30`,
including installation and smoke checks of the 93-file development archive
with SHA-256 `a8ecbebd9d3a498f7a38d4d203c8f9601539c8e2a5784c9960c88bdc5f733019`.
It did not repeat the timed default demo; those measurements are from run #17.

A fresh local run verified both `alpha-view/effect:notes` and
`beta-view/effect:notes` with distinct controls. Omitting any of beta's four
controls, or withholding its marker designation while leaving alpha's intact,
keeps beta incomplete. Across both directions, ingress, correlation and
protected-response coverage remain incomplete, and the CLI still returns
inconclusive. The development test suite passed 101/101 on Linux x64 and
Node 24.22.3. This is controlled fixture evidence, not a production claim.

## Optional read expiry and exact response calibration

[Run #19](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47340171474)
passed six jobs. Three SQLite checks failed: the Linux/Node 22 worker lacked
an expected confirmation, the macOS/Node 22 worker returned a trial error, and
the Windows/Node 26 coverage check found an incomplete notes scope. Existing
logs did not identify the cause of each runner failure.

Controlled local tests reproduced a late reader returning no attestation
without changing the completed trial, and a terminal acknowledgment pipe
closing during an expired read. The supervisor now discards the observation
when that exact optional write receives a broken-pipe error. It independently
validates the final report and still rejects required transport errors.
A missing or failed acknowledgment never grants an attestation. Budgets and
calibration proof requirements are unchanged.

A successful response calibration now requires a matched baseline, baseline
repeat and variant for the exact declared protected operation. A missing or
constant pointer, another operation's observed change, or omission does not
earn credit for that projection. Direct and loopback controls use synthetic
labels in ordinary responses. The overall report remains incomplete.

[Run #20](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47342181805)
passed seven cells. The Windows/Node 22 reader took 224 ms in the failing
marked case and did not satisfy the 150 ms observation requirement; its
disposal also failed. Windows/Node 24 hit the test harness's 30-second
external watch before returning the beta test report. The next test harness
runs the two SQLite-heavy files separately and sequentially. It gives their
CLI subprocesses 125 seconds to return under the unchanged 120-second product
budget. This changes neither product limits nor required assertions.
The cause of the Windows disposal failure is not independently established.

## Scoped SQLite cleanup and collector byte accounting

The final tally of run #21 was seven passing jobs. Windows/Node 24 had
verified cleanup but did not confirm one optional marker; Linux/Node 26
reported unsuccessful disposal on a marker control.
A local regression held the fixture's own synthetic marker write across
its observation deadline and observed SQLite code 5 on the original
disposal connection. The fixture now waits at most 250 ms for that writer
lock and requires closure of exactly one active allocation. A late read
still gets no attestation. This reproduces one plausible CI failure path,
not the known cause of each runner failure.

A separate collector boundary test independently counts UTF-8 for an
ingress snapshot and generated receiver receipts. At 1,048,576 bytes it
retains 32 receipts; one extra byte retains just the 31-receipt prefix
and records `LIMIT_REACHED`. Returned evidence, watermark and the later
ignored observation are checked. This establishes only the configured
per-trial collector cap, not all controller or report-size limits.

The SQLite marker read now gets allocation, notes and journal in a single
prepared snapshot. In 12 alternated Linux CLI pairs, the median timed
read/write/read interval went from 2.301 ms to 1.910 ms; the maximum went
from 2.543 ms to 7.573 ms. Both versions confirmed 12/12 local controls.
These timings exclude IPC and the final acknowledgment and establish no
improvement on Windows or at worst case. The observation deadline is unchanged.

[Run #22](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47345678117)
passed all nine jobs after the SQLite fixture changes, including all three
Windows Node versions. All jobs checked the same 93-file development
archive, SHA-256
`c4fc1a500da1d609c6e726d17e6cdfd375029a461ad284c8fac0b751a32cde36`.
This is one passing cross-platform run, not a bound on future timing or
verification of a 1.0 archive.

## Trial evidence count and redaction boundary

An actual CLI regression generates 48 and 49 synthetic lifecycle findings
per trial. At 48, all 48 summaries per trial remain linked without truncation.
At 49, the first trial retains 48 summaries and reports `LIMIT_REACHED`.
All eligible ordinary receipts omitted from the report are counted, rather
than subtracting unrelated lifecycle summaries from receipt counts. Neither
synthetic raw string appears in stdout or stderr. The separate serialized
report byte ceiling remains outside this exact boundary test.

A second SDK case exceeded the ceiling with no trials: repeated required
not-run calibration summaries occupied the report budget by themselves.
The pre-execution gate now measures normalized static declarations and
requires 65,536 bytes of emergency reserve. The regression checks both sides
of the exact admission boundary independently, including a pre-aborted call.
This is not dynamic work admission; the report may still need reservation
for mandatory evidence added after preflight.

Live admission now retains the byte charge of each pending calibration
and coverage row until the actual row is emitted. The reproduced SDK
case with 64 controls and 40 requested schedules now stays within its
262,144-byte cap, stops with `LIMIT_REACHED`, and preserves every
validated finding and evidence link. The same static-fit boundary can
produce a valid zero-work incomplete report rather than spend the
emergency reserve on ordinary trials. Mandatory proof from an individual
admitted unit may still exceed the remaining room; a verified whole-unit
bound, including replay, is a separate release requirement.

## Ownership fields in evidence summaries

The report builds a new owner record with only a declared actor ID or a
sharing rule registered on the finding's configured sink. Unknown or
undeclared ownership is represented as null. This is a presentation-only
projection, after classification. The test verifies known and unknown
cases, synthetic unlisted properties, and unchanged finding diagnostics.
It does not describe a verified disclosure on a real target.

## Exact correlation control and worker limitation

A package-owned SQLite test uses two authorized writes to distinct rows
owned by the same synthetic principal. Ordinary, paired copied observations,
duplicated stages and missing assignments leave the same outcomes and
persisted rows. The fixture-local test distinguishes these cases. The
worker's current mismatch diagnostics do not retain independent receipt
stage and receiver association, so those diagnostics alone cannot certify
a correlation surface. Such surface coverage remains incomplete.

Run #24's Windows/Node 22 runner also reported startup, watchdog and
SQLite lock failures across several parallel files. Windows test orchestration
now limits general file-level concurrency to two. The isolated SQLite files
remain serialized. No runtime, timeout, assertion, platform or test
requirement has been removed. This runner change needs fresh Windows evidence.

## Matched ingress and healthy concurrency

A copied receiver-authority diagnostic does not certify ingress, even
when declared against that surface. A sequential-control regression
formerly received credit from the declaration alone. Exact ingress and
correlation coverage remain incomplete. Owned direct and loopback adapter
tests use explicit barriers to require both authorized handlers to enter
before either settles; the direct test reads back both saved rows and
the loopback test checks separate request associations.

## Measured optional read timing

CI #26 passed eight jobs. Windows/Node 24 measured 464 ms for the
controller's opted-in marked SQLite reader; the former 150 ms acceptance
limit rejected it. Initial state, drain and disposal still verified.
The revised parent and worker windows are 750 ms and 1,000 ms,
respectively, each still bounded by its remaining trial time and disposal
reservation. Uninspected trials do not wait for this optional step.
A separate status-only CLI result in the same job has not been attributed
to this read. Local regression cases verify on-time acceptance and late
decline; results on a fresh Windows run are required.

## Shipped direct overlap example

The asynchronous direct example uses the same owned synthetic fixture
for both subject and healthy control. At seed 3, the report's decision
tape confirms both authorized own-record handlers were parked together
before either writes. The regression separately verifies receiver receipts,
unchanged state while parked, final state, and no overlap when bypassing
only the rendezvous. This is fixture-specific healthy evidence, not
independent ingress proof or a clean subject verdict.

## Development check: whole-unit report admission

Private development run [#28](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47357077480)
passed all nine jobs at source `37e339a89514cf06d03cb2bb78c643a5278cac65`.
All nine consumed the same 94-file development archive, SHA-256
`3b1bf6746cf3724c28907c12e4db3abe6b48a6cebb7ea6a5e9667232555ce179`.

The next development build reserves report bytes before the first callback
of a matched schedule or control. In a Linux Node 24.22.3 regression of
a package-owned fixture, 355,233 bytes refused both units without a callback;
355,234 bytes admitted the first three executions and refused the second unit.
The earlier finding and evidence references survived. All three optional
presentation tapes were omitted, and the distinct saved witness still
replayed the same finding signature. A tight cap can refuse a fixture even
if its eventual output would have fit. Deadline, cancellation, or trial
limits can still interrupt an admitted schedule. These tests are not a
proof of a universal bound for future report shapes.

A local Linux Node 24.22.3 run passed all 115 tests and the 94-file offline
installed-package checks, including the installed overlap example. Its
development archive SHA-256 was
`7188ed05b8a2ea2403505529133053c15362e0d6baa827ca46f8cd74ed6671c7`;
the next hosted matrix must independently verify its own exact archive.

On the prior source at 37e339a, 300 owned cycles of each transport verified
six trials, 12 operations, and 24 receipts per cycle. After 10 warmups and
an idle interval, the final post-GC heap remained 406,744 bytes above the
direct baseline and 554,392 bytes above the loopback baseline. The sampled
idle endpoints exposed zero server, socket, or timeout resources of the
tracked types. A single loopback diagnostic with 300 warmups and 300 measured
cycles finished below its post-GC heap baseline, while its sampled RSS still
increased. This does not close the memory gate.

Private CI [#29](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47359141654)
verified the same exact development archive in all nine jobs, at source
`37b9f4b6885f879b568bc7547c81365d30da9507`.

## Development check: scoped SQLite journal consistency

The package-owned two-write CLI control now checks sanitized attempted-row
metadata against the independently read SQLite commit journal and exact attempt
confirmation. The ordinary control passes; missing and duplicate copied row
associations leave a bounded `OBSERVER_GAP` even though both writes settle and
the independent journal confirms both commits. The regression checks that the
public report contains no raw association field, temporary database paths or
fixture sentinel. No schema or wire fields were added.

This check compares metadata and observed commits. The journal does not observe
which ticket was delivered or the attempt callback itself. The overall example
remains inconclusive, and the check does not establish ingress or correlation
coverage.

Private CI [#30](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47361751451)
passed all nine jobs for the journal check at source
`1ded3cd97af3e20f066b47f527ceeeff2df7bf14`, with the same 94-file
development archive SHA-256
`f9a1512721c896c1a715f18449c1da43b02da56e1a12015070dcef3d4fe89f4d`.

## Development check: independent loopback listener observations

The repository-only acceptance test matches the owned client's local socket
to the loopback listener and records only two operation and actor ordinals.
The composed trace takes 13 JSON bytes. The same two ordinary writes give
identical outcomes and final rows with the independent observer off and on.
Removing or changing a copied ingress observation changes the comparison
without changing the wire trace or either write.

The independent trace stays in the test process. It is not a CLI worker
attestation, does not count as a complete independent ingress control, and
does not alter permissions, routing, or coverage grades.

A separate repeated lifecycle diagnostic at the #30 source on Linux
Node 24.22.3 ran three fresh processes per transport, each with 300 warmups,
300 measured cycles, and a 1.5-second settling interval before each endpoint
sample. Every cycle verified the same six trials, 12 ordinary operations
and 24 receipts. The median workload duration was 14.27–14.60 ms for direct
and 23.40–30.36 ms for loopback, across those processes. Settled post-GC heap
deltas were +115,016, +116,232 and +115,016 bytes for direct; +153,384,
−1,200,240 and −1,204,624 bytes for loopback. The sampled TCP server, socket
and timeout counts were zero. RSS medians increased in all six runs. These
results show that warmup matters but neither establish absence of memory
growth nor satisfy the no-unexplained-growth target.

Private CI [#31](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47363517172)
passed all nine jobs at source `b4ffc2896b2fd6c5307b0bce356ddd5847449989`
with the same development archive hash as #30.

A second repository-only prototype put the listener in the controller process
and issued only two ordinary own-record writes from a separate child. The
controller allocated one loopback listener per operation before launch. The
13-byte observation contained only two operation and actor ordinals. It rejected
absent, duplicate, other-attempt and copied receipts while before/after state,
receipts and seals stayed identical under observation on and off. The child
client is intentionally test-only rather than the shipped isolated worker.
The shipped adapter still owns its listener inside that worker. This experiment
does not change CLI behavior or grant ingress coverage.

## Development change: reuse the shipped loopback sender

The package's owned HTTP listener and the independently owned listener
acceptance harness now use the same internal request preparation, bounded
loopback transport and response validation. No public package export or CLI
option changes. The test keeps the controller-owned listener's two-operation
observation outside the client process. The shipped CLI does not yet allocate
those listeners outside the worker, so the real CLI still reports loopback
ingress incomplete.

Private CI [#32](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47366489429)
passed all nine jobs at source `e99b4c16b6c97b77c0d83011e1d9c74bcf6c11af`
with development archive SHA-256
`ec497ad41b9d76ef8afebd27c8c091b5a41c2c8b810efad3b372307440a910ea`.

## Development check: the installed controller-owned listener

The canonical example is an explicit exception in location, not in identity:
the controller and trial child each verify pinned copies of the three fixture
modules, the package manifest and the byte-for-byte copy of the actual build
lock in the archive. Other suites continue to use the regular source rules.
The installed example ran eight trials, 16 operations and 32 receipts in a
fresh offline consumer from a different directory. All eight trials drained
and disposed. Invalid, copied and symlinked identities do not inherit the
fixture's verification. A missing or expired independent read left the
trial incomplete and retained its already accepted work and evidence.

This is one package-owned, sequential example. The listener does not grant
complete ingress or correlation coverage. A new release version must explicitly
refresh the manifest and fixture pins from the exact build inputs, then retest
the installed archive. No registry or public repository changes were made.

Private CI [#33](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47370841205)
passed its three Linux jobs and failed its six macOS and Windows jobs on the
prior source. Those six passed the archive digest check, but the installed
fixture exited 2 instead of 4. A symlinked temporary path reproduced the
failure on Linux. The consumer harness now uses the real native path to its
temporary directory, without accepting symlink aliases for the canonical
example itself. The revised hosted matrix is still required.

## Development check: overlapping owned listener controls

The installed example's two healthy controls now require both validated
local requests to reach their independently bound listeners and remain
open before either proceeds. Receipt slots are tracked separately from
global receipt order. Negative tests for changed order or incorrect
operation attribution keep the result inconclusive, and closing an
allocation releases an unmatched parked request. The experiment remains
limited to package-owned synthetic fixtures and does not claim complete
ingress or correlation coverage.

The maintainer-only `node scripts/check-owned-pins.mjs` command checks the
fixed canonical package and fixture inputs and their actual build lock.
`--write` is an explicit maintainer refresh; there is no install-time or
runtime regeneration. Refresh pins for the exact approved release inputs
before testing a new version. This build remains a development build.

Private CI [#34](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47372768037)
passed all nine jobs at source `33ad85a64a95feba9029a8d6b0cafecb5402e161`.
That includes all six formerly failing macOS and Windows jobs. Each verified
the same archive SHA-256
`0c20a56ccd74662a919abeeb5b628c5b594312c50f3f8a93354b57196dcc8f14`.

## Development check: bounded listener evidence in the installed report

The optional `listenerObservation` field is emitted only for the canonical
subprocess example after the parent compares the exact trial with its
independent observation and verifies setup, drain and disposal. It carries
one of two fixed strings: two owned writes, or the same two writes with
overlapping requests. No raw request attributes, credential material,
local addresses or port numbers are included. No field is emitted for
unavailable or expired observation or for copies of the suite. The older
closed report schema cannot validate this new field; use the matching
schema for the development build. Schema validation alone does not
authenticate any external report.

The new field is not a complete ingress or correlation grade. In the
installed one-schedule example, all six subject trials observed two owned
writes and the two healthy controls observed overlapping owned writes.
Coverage remained incomplete and the overall verdict stayed inconclusive.

Private CI [#35](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47375013180)
passed all nine jobs on source `6913bafecd5973cc3579dd56af11dc5b950fbef4`,
with exact development archive SHA-256
`cdc15cb8d4d4ac4b87664bbdc2277d0f9c04830b643c604627d4e111f75b0b3a`.

## Development check: missing attributed copies in the installed example

Each canonical direction has a control that performs the usual two own-row
writes, then omits the ticket from one operation's copied observations.
The supervisor independently confirms both allowed responses, the full
receiver stream, final owned rows and the other operation's intact copies
against the exact terminal result. The control earns its expected
`UNATTRIBUTED_EFFECT` diagnosis, not verified listener evidence. Other-attempt,
cloned and duplicate-copy results cannot qualify.

The installed one-schedule example completed 10 trials and 20 operations and
retained 36 attributed receipts. Both healthy controls kept their bounded
overlap observation. Both missing-ticket control trials remained inconclusive
and emitted no listener observation. This does not prove balanced association
detection; ingress, correlation and the overall suite verdict did not
become complete. No real tenant data are involved.

Private CI [#36](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47376762314)
passed all nine jobs on source `359c04c2701726c54d9c930a15a14c4b04ad7437`,
with exact development archive SHA-256
`40ba184fb4fd9ac0f4df4c89bdcf16e96eae0a8eb7012a0758f7c86df4685e9b`.

## Development check: exchanged diagnostic associations

The installed canonical example separately checks a balanced exchange on
copies of two observed write pairs. The package-owned listeners complete
the same ordinary own-row writes and retain their actual receiver stream.
Only the copied diagnostic association is changed. The supervisor checks
the exact attempt, both operation slots, four copies, responses, final rows
and seals. Omission, duplication, a partial change or unchanged copies do
not qualify as a balanced exchange.

At one schedule per scenario the CLI completed 12 trials, 24 ordinary
operations and 36 accepted observer receipts. Both healthy controls
retained overlap confirmation, and both omission and both exchange controls
stayed inconclusive with the expected diagnosis. The bounded example still
does not establish independent same-actor correlation or general ingress
coverage. All fixture data are synthetic.

Private hosted CI [run 47378460688](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47378460688)
passed all nine jobs on source `7e5779bb25d6ba78140ed3a30b4c696b814bab12`,
with development archive SHA-256
`85f0c80b10df6d89d19c0f675404eae2fb8b25a97c9436fac802847234ac0724`.

## Development check: same-actor operation association

The installed canonical CLI includes a dedicated three-operation profile.
Two ordinary writes use the same actor, input, route and owned row; the
independent listener slots, not actor labels or worker claims, identify the
operations. Both requests remain open before either control write starts.
The second actor retains its own dependent ordinary write.

The supervisor distinguished missing, exchanged and duplicated diagnostic
copies. The deliberate duplicate did not pass the balance control, even
though its diagnostic code matched. The installed example completed 19
trials, settled 45 operations and accepted 62 observer receipts. This is
limited to the three fixed slots. Recovery after interruption and wider
ingress and correlation coverage remain unverified; the overall installed
report remained inconclusive.

Private CI [#38](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47380171328)
passed all nine jobs on source `4ddb706be8d88c22689969cd36fa063ba82f98d1`,
with development archive SHA-256
`acb32688d6c619101321b9f3130c222480c83dd5c9a5ee374af48680b0c9a6af`.

## Development check: expired three-slot inspection

The real trial worker and supervisor exercise a controller read whose reply
arrives after the inspection window. That attempt stays inconclusive,
retains three settled operations/six validated receipts, and has verified
drain and disposal. It carries no verified listener observation. Both
repetitions compared the terminal receipts, decisions, final records and
seals with the normal baseline. All six direct workers exited; all 18
listener ports could be rebound after cleanup. Each report was 26,180 bytes.

The expiry test harness owns cleanup of the expired allocation. The
normal branches use the production runner's cleanup. This is not a
mid-operation cancellation or long-run heap test. No packaged files
were changed for this regression.

## Development diagnostics: CI #39 and benchmark storage

The [public test-only run #39](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47382764370)
passed eight jobs at source `ce3ec48dc16b638857ed241d3e121a0bcd5258a6`.
Windows Node 22 passed the new paired-expiry test but failed a different
SQLite marker subject assertion. The earlier failure did not name the trial
or the lifecycle stage. The assertion still requires every subject trial to
be healthy and now identifies the first affected subject using allowlisted
statuses and codes, its invocation ordinal, and elapsed milliseconds. It
does not include fixture contents, runtime paths or authentication material.

The repeated in-process benchmark now allocates its numeric sample storage
before sampling and reconstructs the same report shape afterward. A separate
installed-archive diagnostic measured roughly 19.3 KB of retained sample
history in the prior harness. Removing that measurement overhead improves
the diagnostic but is not a runtime memory fix. The long-run memory
verification is still open.

## Development check: one protected response projection

The installed canonical CLI compares the same three-operation schedule in
the baseline, baseline repeat, and variant. The package-owned control
changes one fixed synthetic label on `response:first-save` only. The
ordinary runs keep that response fixed. The test independently compares
the normal writes, ingress records, row state, receipts, seals, and other
responses. Missing, constant, or misplaced response observations do not
qualify.

Only this projection is complete in this example. The other response
projections and ingress, correlation, and effect coverage remain
incomplete. The canonical CLI still returns an overall inconclusive
verdict. This control involves no real tenant data or previously known
vulnerability.

## Development check: four protected-actor response projections

The installed canonical fixture now calibrates the protected actor's four
response-data projections: the protected response in each ordinary direction
and both responses from the same protected actor in the paired scenario.
Each calibration repeats the baseline before running the variant against
the same schedule. The synthetic label changes only in the selected response
after the ordinary receipt delivery. Moving the second paired control's
label change to the first save cannot grant coverage to the second save,
even when the overall comparison still emits a response finding.

The three changed-actor projections and the ingress, correlation and effect
grades remain incomplete in this fixture. The overall verdict remains
inconclusive. This is a development check on synthetic owned fixtures, not
a claim about deployed applications.

## Development check: copied ingress disagreement

After the two independently confirmed authorized writes, the regression
changes only a copied ingress observation in the result. The classifier
reports a dispatch mismatch without a violation. The supervisor withholds
listener confirmation; an unrelated diagnostic cannot grant it. This
distinguishes inconsistent metadata from independently verified receiver
authority evidence. The test does not change actual authorization or
complete ingress coverage. It passed on Linux with Node 24.22.3 against
the exact development pack used for the four-response check.

## Development check: directed response declarations

The canonical fixture now declares response projections only for the
actor whose world is held fixed in each directed comparison. The four
protected projections and both ordinary directions are still tested.
The ordinary requests, their receipt stream, independent row observations,
and the rule for earning a grade are unchanged. The opposite actor's
responses are observed as part of the ordinary run but are not declared
as protected comparison surfaces in that direction. The expected overall
verdict remains inconclusive: ingress, correlation and store-effect
coverage are separate and remain incomplete.

## Development check: exact paired receipt association

The canonical paired fixture compares two independently observed writes by
the same actor. A healthy overlapping window is required, as are verified
omission and balanced exchange of copied receipt labels. The listener
reconciles both rejected omission stages against its own original slot;
a generic unattributed notification is not equivalent. The duplicate-label
comparator is separately observed and cannot earn balanced-exchange credit.

Only the paired fixture's receipt association surface can earn this grade.
Its overall result stays inconclusive. This check does not establish ingress
authority, store-effect coverage, or general coverage for other fixtures.

## Development check: one copied store-action diagnostic

The package-owned two-write fixture changes a predeclared action label
only on a copied receipt, after an ordinary authorized own-row write.
The supervisor matches that copy to its untouched receiving operation
and original attempted receipt. An unrelated finding, an absent copy,
or a copy attributed to the other operation earns no credit. Matched
healthy replay preserves both responses, original receiver receipts,
final rows and seals. No actual unauthorized action is attempted.

This verifies one observer diagnostic under the stated fixture
conditions. Store-effect coverage remains incomplete, and the aggregate
result remains inconclusive.

The receiver-authority diagnostic has a separate test-only check. It first
verifies both ordinary authorized writes, then substitutes an inert
fixture identity on one copied receipt solely for classification. It
accepts only the linked operation and receipt, and does not establish
ingress coverage or any application's real authorization behavior.

## Development check: missing and late observer deliveries

Three test-only runs use the installed fixture's normal two own-row writes
and verify its attempt-bound digest against original receiver receipts,
observed authorities and final owned rows. The healthy run retained all
four timely receipts. Omitting one copied commit left an independently
confirmed original write but an incomplete drain and no validated final
state in the trial. Holding one authorized copy until drain retained
exactly one late receipt, verified drain, and no permission violation.
These checks do not change the artifact, CLI grading, or store coverage.

The installed supervisor adjudicator preserves these distinctions:
an omitted copy produces an inconclusive result with `DRAIN_INCOMPLETE`
and `CONTROL_FAILED`, whereas the unchanged late copy adds no violation.
Neither result qualifies as the corresponding declared CLI calibration.

A separate late-pair test retains a bounded copy of both stages, confirms
ordinary settlement before drain, and delivers the two diagnostic copies
in their original order. The original authorized receipts and stored
rows remain untouched. The two linked findings are observed by the
installed-package test harness; a lone changed stage remains inconclusive
and a late unchanged authorized copy remains nonviolating. This does not
establish authenticated CLI pre-drain proof or change a coverage grade.

## Development check: installed late-pair calibration

The canonical CLI retains an attempt-bound digest of the accepted
pre-drain checkpoint. Both ordinary operations must be settled there,
with both allowed responses and only the first two receipts. The
supervisor then reconciles the terminal pair against the independent
listener's original late-pair slots and the sequence-four seal.
The fixed diagnostic labels do not change either authorized write.

The control rejects absent, partial, reversed and wrongly assigned pairs,
and copies without late flags. This gives the fixed diagnostic control
credit only. Store and ingress coverage remain incomplete, and the
overall canonical report remains inconclusive.

## Development check: installed observer omission calibration

Both ordinary authorized writes settle. The canonical supervisor retains
the four genuine receiver receipts, matches its own latest readback and
seal, and checks that the terminal observer report contains the exact
first three receipts. The missing committed copy is linked to its own
operation and sink. A copied terminal object, stale attempt, reordered
or missing records, wrong operation, or unverified disposal cannot earn
the observer-gap diagnosis.

The observer's drain and final-state validation remain incomplete.
This confirms the missing-copy diagnostic only, not an unexplained
state change with a complete receipt stream. Store and ingress grades
and the aggregate inconclusive verdict remain unchanged.
