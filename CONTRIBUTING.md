# Your first contribution

A small change is welcome. You could clarify why the local example exits with code 4, improve a CLI help example, or add an assertion for a missing observation in an existing synthetic test. Use a fixture you own and keep customer records, credentials and deployed endpoints out of issues and pull requests.

## Run the project locally

From a source checkout, use Node.js 22.x, 24.x or 26.x and pnpm 11.25.0. The 1.0.0 contributor commands were checked on Linux with Node.js 24.22.3.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
node dist/cli.js check examples/local-suite.mjs --seed 1 --max-schedules 1 --json
pnpm test
```

The example should report six trials and an inconclusive verdict (exit 4). It exercises ordinary writes in both directions. You can run one test file with `node --test test/store-keys.test.mjs` after building. For packaging or export changes, also run `node scripts/consumer-check.mjs` to install and exercise a local archive.

## Open a pull request

Describe the behavior you changed, why it matters, and the commands you ran. Include your Node version and OS, and identify any checks you could not run. For behavior changes, add a focused synthetic test. If the public contract changes, update the matching schema and guide. The PR template has space for each of these details.

For a security or privacy issue, use [GitHub private vulnerability reporting](https://github.com/SohailKhan0525/tenant-roulette/security/advisories/new). The [security policy](SECURITY.md) explains what sanitized context to include. The project uses the [MIT license](LICENSE) and its [code of conduct](CODE_OF_CONDUCT.md) applies in project spaces.
