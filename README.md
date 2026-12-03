# tenant-roulette

**Your cache is seeing other tenants.**

A Node.js regression harness for checking tenant isolation in trusted test fixtures with synthetic data. Compare what each tenant should be able to see with what the fixture independently observed. Deliberately incomplete runs say so instead of passing on a lack of evidence.

**Development status:** The package is not 1.0 and has not been published to npm. It does not target deployed services or reproduce known vulnerabilities.

## Try the local example

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
node dist/cli.js check examples/local-suite.mjs --max-schedules 1 --json
```

The included example writes synthetic data to each tenant's own record. It runs both directions and returns exit **4** because the demo doesn't include the full runtime calibration matrix. That is an honest incomplete result, not an isolation failure or certification.

## What is observed

- The harness owns the plan. A fixture independently reports the credential it actually used and the controlled receiver's state.
- Cooperative gates schedule the invocation itself. The repeated baseline and altered world must replay the same enabled gates.
- The optional Node HTTP adapter and HTTP reference receiver use their own localhost listeners. Neither accepts a URL or an external target.
- Summary reports omit raw values. A witness is data, not a command or a path to executable code. Replay accepts only the explicitly selected local suite.

The CLI loads the suite in a supervised controller and runs each trial in a fresh process. It can independently recheck a bounded received checkpoint before disposal, but it cannot recover observations the worker did not send. This is not a sandbox. In-process calls can't preempt synchronous user code. Running against a bounded fixture cannot prove that a deployed application is safe.

For scope and outstanding gates, see [scope](docs/scope.md), [release evidence](docs/release-evidence.md), and [research refresh](docs/research-refresh.md).
