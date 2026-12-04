# Publication checklist (not authorization to publish)

The package is still a development build. Do not create a public repository,
registry entry, tag, staged publication, release, or dist-tag from this
document. Those are separate from testing. There is no publish workflow enabled.

## Before asking for approval

- Verify the exact intended npm scope and publisher permissions from an
  authenticated owner session. A public registry 404 or an existing GitHub
  account does not establish either of those. Do not ask for a PAT, npm
  token, password, recovery code, or 2FA secret in chat.
- Review the history and exact file list before changing GitHub visibility.
  The destination is the owner's personal `SohailKhan0525/tenant-roulette`,
  not a GitHub organization. Confirm the identity and private issue-reporting
  route used in public metadata.
- After engineering gates pass, generate **one** exact private review
  tarball. Present npm name, version, Git commit, tarball SHA-256, contents,
  test matrix, and any material limitation. Get explicit owner approval for
  that artifact and requested write destinations before performing a write.
  A rebuilt tarball with different bytes needs new approval.

## Choose the authenticated release path

[Trusted publishing](https://docs.npmjs.com/trusted-publishers/) is configured
in the npm package’s settings. Use the exact approved repository, workflow
and protected environment. Do not assume this is already configured for a
new package. Keep CI test-only until the requirements and permissions are
verified. No long-lived secret is needed when an authorized trusted publisher
is available.

[Staged publishing](https://docs.npmjs.com/staged-publishing/) is also a
registry write. Staging a previously nonexistent package creates a publicly
visible `0.0.0-stage` placeholder even before its contents are approved.
Do not stage as an availability check or to unblock setup. Where approved,
complete npm’s owner review and authentication in the official interface.

For an approved first public release, use the appropriate authenticated path
from [scoped public package guidance](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/)
or the currently supported approved CI path. Verify
[provenance requirements](https://docs.npmjs.com/generating-provenance-statements/)
before promising an attestation for the first release. The existence of CI
or a signed build log is not verified registry provenance.

## Independently verify the result

After an authorized release, separately confirm public GitHub visibility,
the npm package and exact version, registry tarball integrity, expected dist-tag,
provenance if generated, and a fresh install. Do not describe either posting
or publication as completed without an observed result. Review DEV and Reddit
rules separately before any announcement.
