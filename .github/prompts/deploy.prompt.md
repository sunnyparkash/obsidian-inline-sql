---
name: deploy
description: Build the plugin and deploy it to the test vault
agent: agent
---
Build and deploy the Obsidian plugin to the configured test vault.

1. Verify the versions in `package.json`, `package-lock.json` (`version` and `packages[""].version`), and `manifest.json` match. Stop and report any mismatch.
2. Run `npm.cmd run check` and `npm.cmd test`. Stop and report any failure; do not deploy stale build output.
3. Bump the patch version with `npm.cmd version patch --no-git-tag-version --ignore-scripts`. This updates `package.json` and `package-lock.json` without creating a Git tag.
4. Update only `manifest.json`'s `version` to match the new `package.json` version, then verify all three version values match.
5. Run `npm.cmd run build`.
6. Ensure `main.js`, `manifest.json`, and `styles.css` exist in the repository root.
7. Create `tests\vault\.obsidian\plugins\inline-sql` if it does not exist.
8. Copy only `main.js`, `manifest.json`, and `styles.css` from the repository root into that plugin folder.
9. Verify the copied files match the root build assets, and report the deployed plugin version.

Do not create a release, Git tag, or ZIP archive. Do not overwrite any other files in the test vault.
