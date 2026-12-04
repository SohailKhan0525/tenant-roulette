# Local notes store integration

This is a newly authored reference fixture, not an outside deployment or
independent maintainer pilot. It uses Node's built-in SQLite with an in-memory
database and synthetic credentials. It does not contact any external service or
add package dependencies.

From the project root with a supported patched Node release that includes
`node:sqlite` (Node 22 requires 22.13.0 or later):

```sh
pnpm build
node --test test/sqlite-notes.test.mjs
node dist/cli.js check fixtures/sqlite-notes/suite.mjs --max-schedules 1 --json
```

The CLI demonstrates two paired suites, with six trials, 12 operations and 24
receipts. The expected exit is 4: the demonstration does not provide a complete
calibration corpus and intentionally does not claim a clean verdict.

The standalone app in `store.mjs` accepts a synthetic credential, looks up
ownership in the actual SQLite row, and writes through a prepared statement.
It has no test-plan or runner import. The separate adapter adds ingress and
receiver observations; the store's inspector reads the database instead of
reconstructing it from receipts. A test confirms that absent or failing
observers do not change the app's outcome. This is not broad SQLite support or
evidence that another maintainer has integrated the package.

SQLite API reference: <https://nodejs.org/api/sqlite.html>.
