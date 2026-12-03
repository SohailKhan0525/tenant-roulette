# Contributing

Thanks for helping make tenant tests less likely to give a false green. The package is for trusted local fixtures with synthetic data. Do not supply live endpoints, credentials, real tenant data, or security reports in a public issue, test case, or pull request.

1. Use a patched Node.js LTS supported by the package and the exact pnpm version named in `package.json`.
2. Run `pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm test`.
3. Run `node scripts/consumer-check.mjs` after the build. It packs and installs the actual artifact in a fresh temporary project; it does not publish.
4. Add a focused test showing what the change checks. If a test or platform could not be run, say which one and why. Do not substitute a green compile or a configured CI matrix for executed checks.
5. Update the public contract, schemas, and docs together when changing exported behavior or evidence. Show how any change affects incomplete, invalid, and cancelled results as well as success.

Keep scope narrow and avoid new runtime dependencies without explaining why. Preserve synthetic fixtures and deterministic assertions. Review changes to privacy, resource limits, and observation behavior for effects on the system being tested.

Use [Security reporting](SECURITY.md) for sensitive findings. Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in public project spaces.
