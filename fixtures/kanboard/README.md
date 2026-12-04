# Kanboard private-project ownership fixture

Opt-in release evidence from the maintained [Kanboard application](https://github.com/kanboard/kanboard/tree/9879571e13a6fb141515505d5961b174fa51cd39),
MIT, tag v1.2.58 at `9879571e13a6fb141515505d5961b174fa51cd39`.
The test checks the upstream revision, clean application source and bundled
license digest. It never talks to a hosted Kanboard instance.

## Reproduce on Debian 13 Linux x64

From a private repository checkout with Git, Node supporting `node:sqlite`,
pnpm, Python 3, signed Debian apt tooling and normal system libraries:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
bash fixtures/kanboard/prepare-debian.sh
node --test fixtures/kanboard/integration.test.mjs
node dist/cli.js check fixtures/kanboard/suite.mjs --max-schedules 1 --json
```

The opt-in preparation fetches official signed Debian package indexes, extracts
PHP into a temporary directory without installing system packages, pins the
upstream Git revision and writes one untracked runtime-path file under
`node_modules/kanboard-fixture`. The measured PHP version was 8.4.28. Fresh preparation took 20.134 s; the two integration tests took 16.606 s. No PHP or
Kanboard files enter the distributable npm package. Run only on a local machine
you control. Remove that exact temporary setup directory and the untracked
runtime-path file when done.

## What was checked

Each trial seeds two ordinary non-admin accounts, each a manager and owner of
one private project with one task. The stock Kanboard JSON-RPC endpoint
authenticates each user's own local credentials and checks their project
permissions. Each user edits only their own task title. A separate read-only
SQLite connection checks actual project owner, membership, roles and task
contents. With observation enabled, two local SQLite triggers journal the actual
row before and after each committed edit. The companion test compares the same
ordinary HTTP outcomes and full ordered task/project readback once without
these triggers. The observer doesn't change the upstream application's code or
authorization rules. It correlates a single sequential request and verified
user with the stored journal rows; concurrent correlation and journal failure
were not tested.

The isolated CLI exercised both project directions: two schedules, six trials,
12 ordinary operations and 24 receipts, zero incomplete trials. Overall verdict
is still `inconclusive` (exit 4) because this fixture lacks independent
calibration for every surface. This demonstrates local project-scoped ownership
behavior, not tenant-wide confidentiality, denials, a security audit, or
production coverage. The fixture is Linux-tested only. Pinned PHP/application
source validation is outside the harness's JavaScript-only replay identity.
