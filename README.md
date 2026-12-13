# Inline SQL Runner

An Obsidian Desktop plugin prototype for explicitly running SQL queries from Markdown. Requires Obsidian 1.15.1 or later. MongoDB queries compile to aggregation pipelines; SQL Server queries run through the native T-SQL adapter. SQL blocks are rendered with a Run button; running does not edit the note source.

## Documentation

Documentation is maintained in the [GitHub Wiki](https://github.com/sunnyparkash/obsidian-inline-sql/wiki): [Getting Started](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Getting-Started), [SQL Support](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/SQL-Support), [Security](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Security), [Releases](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Releases), and [Publishing and Maintenance](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Publishing-and-Maintenance).

## Install and build

From a local checkout run `npm install`, then `npm run build`. Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/inline-sql/` and enable the plugin in Obsidian.

## Configure

Open **Settings → Community plugins → Inline SQL Runner**, set a password-vault master password, then add either a MongoDB or SQL Server connection. MongoDB URIs may include `username:password@` credentials; percent-encode reserved characters. On save, credentials are extracted and the URI is stored without them. Values entered in the separate username or password fields override their corresponding URI values. SQL Server connections take a host, TCP port (default 1433), optional default database, SQL login username, and password. TLS encryption and certificate validation are enabled by default. Passwords are encrypted before being saved. Unlock the vault after Obsidian restarts to use saved passwords. A default database is optional; choose one per block with `db=`. Use read-only database accounts and test the connection before saving it.

The **Debug** setting is off by default. When enabled, connection tests and query runs are recorded in the single `debug.log` file in the plugin folder. Logs include connection endpoints (never usernames or passwords), SQL text, result row counts and column names (not result values), and MongoDB handshake diagnostics. The file is capped at 256 KB; query text can contain sensitive literals, so enable debug only when needed and review the log before sharing it.

Set note frontmatter:

```yaml
---
sqlConnection: analytics
---
```

Then write a fenced block:

```sql
SELECT customerName, status
FROM customers
WHERE status = 'Active'
ORDER BY customerName
LIMIT 100;
```

An individual block may select another connection or database with ` ```sql connection=reporting db=directory maxRows=100 ` (without the spaces around the fence). Current block options: `connection`, `db`, `id`, `result`, `timeout`, `maxRows`. The database may be supplied per block; otherwise the connection's configured default database is used. Unknown options are surfaced as a warning. Query execution is always user-triggered.

## Current SQL subset

MongoDB supports one-collection `SELECT`, field projection and `SELECT *`, a basic two-collection `INNER JOIN` on equality, basic scalar comparisons, `AND`/`OR`/`NOT`, `LIKE`, simple `IS NULL`, `ORDER BY`, `LIMIT`, and `OFFSET`. SQL Server runs native T-SQL after validating one read-only `SELECT` and injecting a server-side row cap. See [SQL-SUPPORT.md](SQL-SUPPORT.md) for compatibility details. The plugin does not claim full cross-database SQL compatibility.

## Security and limitations

The MongoDB driver runs in Obsidian's desktop renderer. Electron `safeStorage` is a main-process API, and ordinary plugins cannot use it directly. Saved database passwords are encrypted with AES-GCM using a key derived from a master password with PBKDF2; only ciphertext is written to plugin settings. The key stays in memory only while the vault is unlocked. If the master password is lost, saved passwords cannot be recovered. Credentials supplied in a MongoDB URI are removed from the URI before saving, and passwords are stored through the encrypted credential vault. Prefer read-only MongoDB users and TLS. This prototype does not yet implement cancellation, reusable connection pooling, sortable/exportable result tables, or aggregation SQL.

Only desktop Obsidian is targeted. Do not use this plugin with untrusted vault content or high-privilege database accounts.
