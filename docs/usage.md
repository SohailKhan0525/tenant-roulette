# Installation and use

This is documentation for the private development build. There is no public
npm install for this release yet. Use the exact archive from a verified build.

## Install an archive

Start in a fresh local project. Verify its SHA-256 against your review record
before installing. None of the project’s install paths require lifecycle scripts.

```sh
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ./tenant-roulette.tgz
npm exec --offline -- tenant-roulette --version
npm exec --offline -- tenant-roulette --help
```

Use a patched Node 22, 24, or 26 runtime. The development archive with the
budget-report fix was exercised on Linux, Windows and macOS on all three
Node lines in [run #11](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47323997383).
TypeScript consumers use NodeNext module resolution. The documented floor is
5.9.3; the installed declarations were also exercised with 7.0.2 on the earlier
development archive. See the release evidence for which archive each test used.

## Run a trusted fixture

From a built source checkout, run the small reference example:

```sh
node dist/cli.js check examples/local-suite.mjs --seed 1 --max-schedules 1 --json
```

Run only your own trusted local fixture modules with synthetic data. The
CLI imports executable JavaScript. It supervises its workers but is not a
sandbox, remote scanner, or authorization enforcement layer. The direct-call
SDK runs in the calling process and cannot interrupt synchronous application
code that does not yield. The loopback adapter owns its local server; it
does not take an arbitrary remote target.

Use `--out-dir` with a dedicated local output directory for artifacts. Avoid
`--force` unless you intend to replace existing output. Do not enable
`--include-synthetic-values` unless fixture inputs are synthetic and safe
to share. Middleware logs and returned success codes are not independent
observations.

## Interpret the result

| Exit | Meaning |
| --- | --- |
| 0 | Bounded no-violation result for the admitted and calibrated test. Not proof of isolation. |
| 1 | An independently adjudicated violation was observed in the declared fixture. |
| 2 | Input, suite, or witness rejected. |
| 3 | An execution or tool error. |
| 4 | Inconclusive, commonly from absent calibration, observation, or budget. |
| 130 | Cancelled. |

For exit 4, distinguish a validated report with incomplete coverage from a
diagnostic with no final report. In the latter case do not infer any completed
operation or effect count. The shipped small demo admits six trials and
normally exercises two schedules; it is deliberately not a substitute for
calibrating your real fixture. See `report.summary` and `report.details`
when using JSON output. A large default run may stop admitting work before
the hard deadline to return its validated partial coverage. For fast smoke
checks use an explicit small schedule budget.

## Inspect data without running a fixture

```sh
npm exec --offline -- tenant-roulette schema report
npm exec --offline -- tenant-roulette explain ./report.json
```

A witness is versioned data, not executable code. To replay, select the
trusted suite separately:

```sh
npm exec --offline -- tenant-roulette replay ./witness.json --suite ./suite.mjs --json
```

Replay requires compatible runtime, suite/source identity, operation plan,
adapter and schedule semantics. Fix the identity mismatch instead of editing
a witness to force it to replay.

For suite checks, the SDK measures the normalized not-run calibration rows and
minimum incomplete coverage rows as UTF-8 JSON, then adds the 65,536-byte
emergency proof reserve. An incompatible report budget raises `INVALID_SUITE`
before trial admission or fixture creation, including when the signal is already
aborted. Compatible pre-aborted checks return a cancelled report. The CLI has
already loaded the selected module and obtained the suite declaration at this
point. This static check covers declaration costs. Dynamic trial and proof
records still require separate budgeting.

During suite execution, pending mandatory rows stay charged until their actual
rows enter the report. A statically compatible budget can therefore return
`inconclusive` with `LIMIT_REACHED` and zero trial callbacks when the report
envelope and emergency reserve leave no ordinary capacity.

For an opted-in independent database inspection after drain, the supervisor
allows up to 750 ms for the reader and the worker allows up to 1,000 ms for
the handshake. Both cutoffs preserve the remaining disposal reserve. The prior
150 ms reader cutoff declined a measured 464 ms synchronous marked read on a
Windows Node 24 CI runner. The new maxima add 600 ms of reader allowance and
800 ms of worker wait per opted-in trial; those intervals overlap. A synchronous
reader can block its own event loop past the cutoff. Its late result earns no
attestation. Scheduling delays can still exhaust either window. Ordinary trials
without an inspector skip the handshake.
