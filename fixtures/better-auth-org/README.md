# Better Auth organization verification

Opt-in development test of the upstream organization plugin and its default
owner permission. Better Auth v1.7.29 is MIT licensed. Its release tag resolves
to 1e479e3ef6690fac21e8e17b81eef2794c808d60 in better-auth/better-auth.
The local package-lock.json pins the npm distribution and dependency integrity.

From this directory on Node 24.22.3 with npm 11.19.1:

    npm ci --ignore-scripts --no-audit --no-fund --workspaces=false
    node --test organization.test.mjs

Each comparison starts with a fresh private SQLite file migrated by Better Auth.
Two email sign-ups obtain separate sessions. Each account creates its own
organization and renames it using the stock POST /api/auth/organization/update
handler. The optional before/after hooks observe the checked member, session user and name.
A separate read-only SQLite connection checks both organizations after every
write and verifies that membership IDs, roles and relationships stay unchanged.
Across fresh runs the test compares stable response fields and organization and
membership projections, since generated IDs differ. Telemetry is disabled.
A fixture-only throwing callback is also compared to the observer-free baseline.
Hook errors are counted out of band, then reflected as incomplete evidence.
Requests go directly to the Fetch handler; no socket is opened.

From the repository root, build the project and run the isolated CLI:

    pnpm install --frozen-lockfile --ignore-scripts
    pnpm build
    node --test fixtures/better-auth-org/*.test.mjs
    node dist/cli.js check fixtures/better-auth-org/suite.mjs --max-schedules 1 --json

Each trial verifies the session through get-session, joins the authenticated
user to its persisted owner membership and verifies the active organization.
The update handler independently resolves the member and performs its own
permission check. Hooks use those actual objects and SQL readback to report
effects. AsyncLocalStorage carries only the correlation ticket. Separate
read-only queries inventory every organization and its owner. A transaction-
local effect is recorded by a SQLite trigger in an auxiliary journal in the
observed database; ordinary requests, including a second run without either
hooks or journal, use the same plugin. The one-update-per-organization plan
uses the persisted slug as its effect ID and binding.

Expected CLI result: exit 4, inconclusive, two completed schedules, six trials,
twelve operations, twenty-four receipts and two scenario-level OBSERVER_GAP
findings. There is no calibration corpus. This locally authored integration
exercises a maintained library's owner rename. It does not test a deployed app,
denials, failing SQLite journal writes, rollback, multi-membership, or
concurrent requests.
Each org name is a world input; no confidentiality guarantee is inferred.

To run the optional limited calibration exercise:

    node dist/cli.js check fixtures/better-auth-org/calibration-suite.mjs --max-schedules 1 --json

It runs the unchanged healthy control and a control that omits a synthetic
receipt's correlation ticket, in both directions. Requests and persisted
updates are unchanged. Both omitted-ticket controls must report
`UNATTRIBUTED_EFFECT` and remain inconclusive. The four controls do not
complete calibration for all surfaces.
