# Research refresh: Tenant Roulette

**Checked 3 December 2026.** This is a documentation-level refresh, not a runtime evaluation, a novelty certification, or a release sign-off.

## Runtime and publication facts

- The [official Node.js release table](https://nodejs.org/en/about/previous-releases) lists 22 (Jod), 24 (Krypton), and 26 (Lithium) as LTS. The [Release Working Group schedule](https://github.com/nodejs/Release) describes Active and Maintenance LTS. Use current patched releases, record actual Node and OS versions for each job, and do not equate a configured matrix with a passing test run.
- [npm supports free organizations for public packages only](https://docs.npmjs.com/organizations/); private npm packages require a paid plan. A private GitHub repository and private npm registry publication are separate. Local packing needs neither a published version nor a paid organization.
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) requires npm 11.5.1+ and Node 22.14.0+ on the publishing runner. Hosted GitHub Actions can use OIDC with exact repository and workflow settings rather than a long-lived token. Initial trusted publisher configurations must validate within two days of setup. The docs say automatic provenance is not supported from a private repo even when the package is public. Verify supported first-release setup once the owner and scope are settled. Do not configure an active publisher or run any registry writes during release preparation.
- The proposed scope and package identity are provisional. A package lookup does not establish who owns a scope or whether npm will permit publication. Check authenticated ownership after the namespace decision. No account changes or publishing were performed for this research.

## Adjacent tools: what the project must not claim to have invented

| Primary source | Documented overlap | What the source did not establish |
| --- | --- | --- |
| [TenantFence repository](https://github.com/ranajahanzaib/tenant-fence) | Tenant-isolation tests with two synthetic tenant identities, verified fixtures, independent owner readback, baseline restoration, and reproducible results. | A generic, in-process Node application-fixture protocol joining receiver evidence and checked cooperative scheduling. |
| [TenantLayer testing docs](https://github.com/tenantlayer-io/tenantlayer/blob/main/docs/testing.md) | Non-vacuous assertions using an independently seeded/inspected PostgreSQL fixture, a separate application role, reused pooled connections, and examples covering asynchronous context. | Comparable paired fixture-view and replay integration for explicitly registered Node sinks. |
| [UltraFabric verification docs](https://ultrafabric.dev/docs/verification/) and [status](https://ultrafabric.dev/docs/status/) | Paired hidden-state tests, intentionally broken controls, and tests of the harness itself. The product is a database in development, not a general Node test package. | Runtime adoption, equivalence, or availability of an application-level npm library. |

The useful hypothesis is about making combinations of these techniques practical in **owned, synthetic Node test fixtures**: intended actors kept by the controller, actual outcomes observed independently, equivalent initial worlds checked, declared output compared, and cooperative execution choices recorded. No evidence from this refresh supports “first ever,” automated vulnerability discovery, compatibility with arbitrary apps, or a security proof. The sources above were read, not installed or benchmarked.

## Release wording gate

Only claim a feature after running it through the packaged entry point from a clean consumer. Link to the exact public source/artifact and retain versioned test receipts; label unverified environments and unsupported behaviors. A concise educational explanation can describe an independent view of a synthetic fixture without publishing exploit steps, production instructions, credentials, or private data.
