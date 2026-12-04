# Development dependency and runtime support review

Current package: `@unhinged-labs/tenant-roulette@0.0.0-dev.2`. There
are no npm runtime, optional, or peer dependencies. Runtime functionality
uses Node built-ins, and the packed examples use the package’s own exports.
The support baseline still needs confirmation against the exact 1.0 archive.

| Pinned root dependency | Role | License from installed metadata |
| --- | --- | --- |
| `typescript@5.9.3` | Development compiler | Apache-2.0 |
| `@types/node@22.20.7` | Development Node types | MIT |
| `undici-types@6.21.0` | Transitive types only | MIT |

The root lockfile records package integrity. The package checkout's
`allowBuilds: {}` permits no listed dependency build scripts and the
verified build uses `pnpm install --frozen-lockfile --ignore-scripts`.
None of these three installed packages declared a preinstall, install,
or postinstall script. Their compiler and type files are not on the
package’s install path. The verified npm tarball contains no `node_modules`.

## Executed audit

On 2026-12-04 using Node 24.22.3 and pnpm 11.25.0 on Linux x64, both
`pnpm audit --prod --json` and `pnpm audit --dev --json` exited 0.
The registry reported zero known advisories across zero production and
three development entries. See the [machine-readable reports](dependency-audit-dev.json).
No reported advisory needed a reachability disposition in this snapshot.
Registry coverage is not proof that our source code or Node itself is secure.
Opt-in fixtures use separate code and lockfiles and were not included in
this root audit; they are not included in the npm package.

## Runtime scope

The [Node Release Working Group’s schedule](https://github.com/nodejs/Release#release-schedule)
lists Node 22, 24, and 26 as supported LTS lines on the audit date.
[Run #12](https://github.com/SohailKhan0525/tenant-roulette/actions/runs/47327852445)
verified this development archive on all nine OS/runtime combinations.
The older major lines are supported only with current secure patches.
After an official end-of-life, recheck the package support policy and
document any versioned change rather than implying coverage from old CI.

Re-run this audit, license review and clean-consumer check whenever the
lockfile changes and when preparing the exact 1.0 archive. Keep any
experimental integration dependencies outside the package.
