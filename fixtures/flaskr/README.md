# Pallets Flaskr author-owned updates

This opt-in development fixture runs the Pallets-maintained Flask tutorial blog
from its upstream checkout. Flask 3.1.3 resolves to commit
`22d924701a6ae2e4cd01e9a15bbaf3946094af65`. The tutorial names Pallets as
maintainer in its pyproject.toml and ships its own BSD-3-Clause LICENSE.txt.
The test checks the checkout HEAD, clean tutorial tree and license digest.

[Upstream source and license](https://github.com/pallets/flask/tree/22d924701a6ae2e4cd01e9a15bbaf3946094af65/examples/tutorial)

## Run from the project root

Use a private development checkout, a supported Node with node:sqlite, Python
with venv and sqlite3, and Git. The following Linux commands use network only
to acquire development dependencies. The tests use synthetic accounts and
ephemeral HTTP servers on 127.0.0.1. Flaskr has no external integration in
this configuration. The fixture uses the stock routes, signed session,
password hashing, current-user lookup, author check and database commit.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
git clone --depth 1 --branch 3.1.3 https://github.com/pallets/flask.git node_modules/flaskr-upstream
test "$(git -C node_modules/flaskr-upstream rev-parse HEAD)" = 22d924701a6ae2e4cd01e9a15bbaf3946094af65
python3 -m venv node_modules/flaskr-venv
node_modules/flaskr-venv/bin/python -m pip install ./node_modules/flaskr-upstream blinker==1.9.0 click==8.5.1 itsdangerous==2.2.0 Jinja2==3.1.6 MarkupSafe==3.0.4 Werkzeug==3.1.9
node --test fixtures/flaskr/integration.test.mjs
node dist/cli.js check fixtures/flaskr/suite.mjs --max-schedules 1 --json
```

One fresh clone, revision check, venv creation and Python dependency install
took 6.626 s in Codex Cloud (Linux x64, Python 3.12.14). This measures machine
setup for the extra fixture. Engineering time and independent maintainer setup
effort were not measured. The three integration tests took 10.219 s on Node
24.22.3. The CLI returned exit 4, inconclusive, with two completed schedules,
six trials, twelve observed operations, twenty-four receipts, zero incomplete
trials and one scenario-level OBSERVER_GAP per direction.

## What the comparison covers

Two registered users create and update their own articles through ordinary
HTTP form submissions. On an observed update, a Flask hook installed after
the upstream authentication hook reads g.user. Connection-local SQLite
BEFORE and AFTER UPDATE triggers capture that same authenticated subject,
the target row's stored author, row ID and body. Audit rows participate in
the app transaction. A separate read-only node:sqlite connection reads
committed audit rows and the actual post/user tables. Initial and final post
state come from the tables independently of the audit. The companion test
repeats the same authorized requests with the hook, triggers and audit table
absent and compares redirect destinations and ordered IDs, owners, titles and
bodies. Generated timestamps and password hashes are outside that comparison.

Flaskr enforces per-author editing and publicly lists posts. The harness maps
each author to its own synthetic tenant label for the paired-world contract.
It does not establish tenant-wide authorization or confidentiality of posts.
Coverage is successful synchronous row updates, one per author per trial.
A fresh short-lived server handles each setup or update; parallel requests,
long-lived sessions, rejected writes, rollback, deletion and production
deployment were not exercised. Both receipts describe a transaction that
committed. A rolled-back transaction would also roll back its audit rows.
Observer-induced errors were not tested. The suite has no calibration corpus.
The library's source-identity verifier excludes Python; the upstream pin and
license checks are separate from replay identity. Linux results only.
