# Security policy

Tenant Roulette is not a production scanner, an isolation control, or a sandbox. It runs trusted test modules locally using synthetic data. A passing test only describes the covered scenario, fixtures, and observations. Do not run untrusted suite modules on systems that hold credentials or customer data.

## Reporting

For an issue in Tenant Roulette that could affect users’ security or privacy, open the repository’s [Security Advisories page](https://github.com/SohailKhan0525/tenant-roulette/security/advisories) and select **Report a vulnerability** to send a private report. If you do not see the button, sign in to GitHub before opening the page. Do not post sensitive details in a public issue, pull request, or discussion. Report an issue in a different project to the maintainer of that project through its own disclosure process.

Provide the affected package version and commit, Node and OS versions, what boundary is affected, and what you expected the package to report. Use a minimal safe description and sanitized evidence. Do not include real tenant records, authentication material, production addresses, or raw reports that may contain sensitive values.

Security fixes normally target the current supported release line. Check release notes for affected and fixed versions; no response-time or future support commitment is implied.
