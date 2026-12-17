# Release Notes

## Version 0.1.13

- **Date:** 2026-12-16
- **Summary:** Add SQL Server authentication options and safer debug diagnostics.
- **Release type:** Patch
- **GitHub release:** [Inline SQL Runner 0.1.13](https://github.com/sunnyparkash/obsidian-inline-sql/releases/tag/0.1.13)

### Features
- Support Windows NTLM and Microsoft Entra ID authentication for SQL Server, including default credentials, service principals, access tokens, and username/password flows.
- Add a single plugin-folder debug log for connection and query diagnostics.

### Improvements
- Document explicit NTLM credentials and Entra authentication constraints.
- Cap debug logs at 256 KB and separate credential-safe connection summaries from SQL and result summaries.
- Expand SQL Server authentication configuration coverage.

### Fixes
- Redact debug output while preserving connection endpoints, SQL text, row counts, column names, and MongoDB handshake diagnostics.
- Reject incomplete SQL Server authentication settings before attempting a connection.

## Version 0.1.12

- **Date:** 2026-12-12
- **Summary:** Add reusable note-scoped results, frontmatter defaults, direct SQL editing, and expanded result export controls.
- **Release type:** Patch
- **GitHub release:** [Inline SQL Runner 0.1.12](https://github.com/sunnyparkash/obsidian-inline-sql/releases/tag/0.1.12)

### Features
- Store successful query results in memory and reference them from later SQL blocks in the same note.
- Support stored result tables, column lists, and first-row scalar values for MongoDB and SQL Server.
- Add grouped connections with selectable environments and customizable environment colors.

### Improvements
- Add note-level connection, group, environment, and database defaults, with block-level overrides.
- Make SQL blocks directly editable with automatic note saving.
- Add Table/JSON result views and TSV, JSON, fixed-width text, and Markdown table copy formats.

### Fixes
- Show inline errors for missing stored results instead of sending incomplete queries to the database.
- Accept `store=name` flags and display the stored result name in the footer.

## Version 0.1.4

- **Date:** 2026-12-12
- **Summary:** Address Obsidian review findings with searchable settings, safer SQL validation, and no query logging.
- **Release type:** Patch
- **GitHub release:** [Inline SQL Runner 0.1.4](https://github.com/sunnyparkash/obsidian-inline-sql/releases/tag/0.1.4)

### Features
- None.

### Improvements
- Migrated plugin settings to Obsidian's declarative, searchable settings API.
- Removed console logging of SQL statements, database results, and errors.
- Replaced untyped SQL parser AST handling with validated unknown values.
- Reject MongoDB file-backed TLS certificate and OIDC URI options not supported by the plugin.

### Fixes
- Removed the plugin name from settings headings and refreshed settings with `update()`.
- Wrapped asynchronous UI actions so event handlers do not return unhandled promises.
- Added SQL Server query validation and row-limit tests.

## Version 0.1.3

- **Date:** 2026-12-12
- **Summary:** Upgrade the MongoDB driver, meet the current Obsidian runtime floor, and publish provenance-attested assets.
- **Release type:** Patch
- **GitHub release:** [Inline SQL Runner 0.1.3](https://github.com/sunnyparkash/obsidian-inline-sql/releases/tag/0.1.3)

### Features
- None.

### Improvements
- Upgraded the MongoDB Node.js driver to 7.10.0 and set the minimum Obsidian version to 1.16.1.
- Generate and attest release assets from the tagged source in GitHub Actions.
- Use Node's built-in module list instead of the deprecated `builtin-modules` package.

### Fixes
- Replaced the raw settings heading with an Obsidian `Setting` heading.
- Removed the critical MongoDB driver advisory by upgrading to a patched version.

## Version 0.1.2

- **Date:** 2026-12-12
- **Summary:** Rename the plugin to meet Obsidian Community directory naming requirements.
- **Release type:** Patch
- **GitHub release:** [Inline SQL Runner 0.1.2](https://github.com/sunnyparkash/obsidian-inline-sql/releases/tag/0.1.2)

### Features
- None.

### Improvements
- Renamed the plugin display name to `Inline SQL Runner` in the manifest, README, and settings.

### Fixes
- Removed the prohibited `Obsidian` term from the plugin display name.

## Version 0.1.1

- **Date:** 2026-12-12
- **Summary:** Align the plugin ID with Obsidian directory requirements and add the MIT license.
- **Release type:** Patch
- **GitHub release:** [Obsidian SQL Runner 0.1.1](https://github.com/sunnyparkash/obsidian-inline-sql/releases/tag/0.1.1)

### Features
- None.

### Improvements
- Changed the plugin ID to `inline-sql`.
- Added the MIT license file.

### Fixes
- None.

## Version 0.1.0

- **Date:** 2026-12-12
- **Summary:** Initial prototype for running supported SQL against MongoDB and SQL Server from Obsidian.
- **Release type:** Initial pre-release
- **GitHub release:** [Obsidian SQL Runner 0.1.0](https://github.com/sunnyparkash/obsidian-inline-sql/releases/tag/0.1.0)

### Features
- Added explicit SQL code-block execution in Obsidian notes.
- Added MongoDB and SQL Server connections.
- Added SQL block options for connection, database, timeout, and maximum row count.
- Added an AES-GCM credential vault protected by a master password.
- Added packaged plugin artifacts and GitHub Wiki documentation.

### Improvements
- Added MongoDB support for projections, joins, filtering, ordering, limits, and offsets.
- Added native SQL Server `SELECT` execution with server-side row limits.
- Added credential migration and vault lock controls.
- Added repository release and credential-safety guidance.

### Fixes
- Rejected MongoDB URIs containing embedded credentials.
- Redacted database credentials from connection-test errors.
- Prevented HTML injection in rendered result tables.
- Rejected write statements and multiple SQL statements.
