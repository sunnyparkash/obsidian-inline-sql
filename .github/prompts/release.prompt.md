---
name: release
description: Generate release notes from recent changes
agent: agent
---
Inspect the recent git log since the last tag and maintain `release.md`.

For each release, include:
- A release date
- A concise summary
- A release type
- Structured notes grouped by Features, Improvements, and Fixes
- Ensure the release tag exactly matches `manifest.json`'s version (no `v` prefix).
- Attach only `main.js`, `manifest.json`, and `styles.css` as individual GitHub Release assets. Do not attach ZIP archives or other unsupported files.
- Build release assets from the tagged source in GitHub Actions and generate artifact attestations for the released files.
- Confirm the release workflow succeeds and verify the tag, manifest version, and attested release assets before announcing the release.

After the GitHub release is published, update the GitHub Wiki to match the shipped behavior:
- Update any documentation pages affected by the release.
- Add or update a Releases page with the version, date, release type, concise summary, and link to the published release.
- Do not document unreleased changes.
