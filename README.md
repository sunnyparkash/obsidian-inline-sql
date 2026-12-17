# Inline SQL Runner

An Obsidian Desktop plugin prototype for explicitly running SQL queries from Markdown. Requires Obsidian 1.15.1 or later. MongoDB queries compile to aggregation pipelines; SQL Server queries run through the native T-SQL adapter. SQL blocks are rendered with a Run button; running does not edit the note source.

## Documentation

Documentation is maintained in the [GitHub Wiki](https://github.com/sunnyparkash/obsidian-inline-sql/wiki): [Getting Started](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Getting-Started), [SQL Support](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/SQL-Support), [Security](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Security), [Releases](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Releases), and [Publishing and Maintenance](https://github.com/sunnyparkash/obsidian-inline-sql/wiki/Publishing-and-Maintenance).

## Install and build

From a local checkout run `npm install`, then `npm run build`. Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/inline-sql/` and enable the plugin in Obsidian.

## Configure

Open **Settings → Community plugins → Inline SQL Runner**, set a password-vault master password, then add either a MongoDB or SQL Server connection. MongoDB URIs may include `username:password@` credentials; percent-encode reserved characters. On save, credentials are extracted and the URI is stored without them. Values entered in the separate username or password fields override their corresponding URI values. SQL Server supports SQL Server logins, Windows NTLM credentials (username, password, and domain), and Microsoft Entra ID default credentials, service principals, access tokens, or username/password. NTLM does not use the current Windows identity; Entra username/password may be blocked by MFA or tenant policy. Certificate- and asymmetric-key-mapped principals are for code signing and cannot be used to connect. TLS encryption and certificate validation are enabled by default. Passwords, client secrets, and access tokens are encrypted before being saved. Unlock the vault after Obsidian restarts to use saved credentials. A default database is optional; choose one per block with `db=`. Use read-only database accounts and test the connection before saving it.

The **Debug** setting is off by default. When enabled, connection tests and query runs are recorded in the single `debug.log` file in the plugin folder. Logs include connection endpoints (never usernames or passwords), SQL text, result row counts and column names (not result values), and MongoDB handshake diagnostics. The file is capped at 256 KB; query text can contain sensitive literals, so enable debug only when needed and review the log before sharing it.

Set note frontmatter:

```yaml
---
sqlConnection: analytics
sqlDb: directory
---
```

For grouped connections, use `sqlGroup` and `sqlEnv` instead of `sqlConnection`:

```yaml
---
sqlGroup: reporting
sqlEnv: qa
sqlDb: directory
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

Connections can remain standalone or be assigned a group and environment in the connection form. For example, group `openage` with environments `dev`, `qa`, and `prod` creates selectable connections such as `openage:qa`; an omitted environment is `default`. Each environment can have its own badge color.

A block may select a connection, group/environment, or database with ` ```sql group=openage env=qa db=directory maxRows=100 ` (without the spaces around the fence). Use `connection=reporting` to select an exact connection; it takes precedence over `group=` and `env=`. If `env=` is omitted, the group's `default` environment is used. A grouped block has an environment selector; changing it only changes the selected connection and clears the previous result. Click **Run query** to execute against the newly selected environment. Other block options are `db`, `id`, `result`, `timeout`, and `maxRows`. Note frontmatter keys `sqlConnection`, `sqlGroup`, `sqlEnv`, and `sqlDb` provide per-note defaults (`sqlDatabase` is also accepted instead of `sqlDb`). A block's `connection=`, `group=`, `env=`, or `db=` value overrides the corresponding frontmatter value. The database otherwise falls back to the connection's configured default. Unknown options are surfaced as a warning. Query execution is always user-triggered.

## Reusing results in a note

Give a block a `store=name` fence flag to keep its successful result in memory for other SQL blocks in the same note. Use `FROM @name` or `JOIN @name` as a table, or `@name.column` as a column list (for example inside `IN (...)`). `@name.first.column` selects the first stored value as a scalar. Run the defining block before blocks that use it; missing references are shown as inline errors.

```sql store=user_stats
SELECT user_id, amount
FROM orders;
```

```sql
SELECT * FROM @user_stats WHERE amount > 100;
```

The cache is in-memory only, scoped to the note path, and cleared when the note closes or the plugin unloads. Re-running a store block replaces its prior result. `refresh: true` is accepted for forward compatibility, but v1 uses the last stored result and does not re-run its defining block. MongoDB stored table references use the server's `$documents` aggregation stage (MongoDB 6.0+); the normal SQL subset and read-only restrictions still apply.

Edit SQL directly in the code field; changes are saved to the note automatically as you type. Click **Run query** to execute the current SQL. Results default to Table view; use the footer's Table/JSON selector to change the view. Click a table header to sort ascending, descending, or clear sorting; sorting is client-side and also applies when copying. The footer's **Copy** controls export TSV, JSON, fixed-width text, or a Markdown table. **With Header** applies to TSV and fixed-width text; JSON objects include field names, and Markdown tables require a header row. In Table view, right-click a row or cell for additional copy actions. Query status, stored result name, and row/time summary appear in the footer.

## Current SQL subset

MongoDB supports one-collection `SELECT`, field projection and `SELECT *`, a basic two-collection `INNER JOIN` on equality, basic scalar comparisons, `IN`/`NOT IN`, `AND`/`OR`/`NOT`, `LIKE`, simple `IS NULL`, `ORDER BY`, `LIMIT`, and `OFFSET`. SQL Server runs native T-SQL after validating one read-only `SELECT` and injecting a server-side row cap. See [SQL-SUPPORT.md](SQL-SUPPORT.md) for compatibility details. The plugin does not claim full cross-database SQL compatibility.

## Security and limitations

The MongoDB driver runs in Obsidian's desktop renderer. Electron `safeStorage` is a main-process API, and ordinary plugins cannot use it directly. Saved database passwords and SQL Server client secrets/access tokens are encrypted with AES-GCM using a key derived from a master password with PBKDF2; only ciphertext is written to plugin settings. The key stays in memory only while the vault is unlocked. If the master password is lost, saved credentials cannot be recovered. Credentials supplied in a MongoDB URI are removed from the URI before saving. Prefer read-only database users and TLS. This prototype does not yet implement cancellation, reusable connection pooling, or aggregation SQL.

Only desktop Obsidian is targeted. Do not use this plugin with untrusted vault content or high-privilege database accounts.
