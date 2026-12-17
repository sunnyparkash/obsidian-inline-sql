# SQL support

The parser is AST-based (`node-sql-parser`) and the compiler accepts only a deliberately small subset. Inputs outside this list should fail with an error; this is not a general SQL database frontend.

| Feature | Status |
|---|---|
| One collection in `FROM` | Supported |
| One `INNER JOIN` between two collections using a qualified field equality | Supported via MongoDB `$lookup`; aliases must qualify both join keys |
| `SELECT *` and scalar field projection | Supported |
| `WHERE` scalar comparisons, `AND`, `OR`, `NOT` | Supported |
| `IN` / `NOT IN` value lists | Supported |
| `LIKE` / `NOT LIKE` basic `%` and `_` patterns | Supported |
| `IS NULL` / `IS NOT NULL` | Partial; missing and explicit null semantics differ |
| `ORDER BY`, `LIMIT`, `OFFSET` | Supported |
| Aliases | Projection aliases supported |
| `COUNT`, other aggregates, `GROUP BY`, `DISTINCT` | Not implemented |
| Arithmetic and `CASE` | Not implemented |
| `LEFT`/`RIGHT`/`FULL`/`CROSS JOIN`, non-equality or multi-condition joins, more than two collections | Rejected |
| `SELECT *` with a join | Rejected as ambiguous; select explicit fields and use aliases to distinguish repeated names |
| `UNION`, CTE, subqueries, windows | Rejected |
| `INSERT`, `UPDATE`, `DELETE`, DDL, multiple statements | Rejected |

MongoDB arrays and BSON values are returned using the driver object representation and JSON stringification in table cells. ObjectId, Decimal128, Long, Binary, and dates need dedicated display normalization before this can be considered production-ready. SQL three-valued logic and missing-field behavior are not fully preserved yet.

## SQL Server

SQL Server uses the `mssql` package with its default Tedious JavaScript driver. The plugin parses queries as Transact-SQL, requires one `SELECT` statement, rejects CTEs and writes, and injects or clamps `TOP` so SQL Server returns no more than the configured maximum rows. Numeric `TOP` and `OFFSET … FETCH NEXT` are supported; `TOP PERCENT` and OFFSET without FETCH are rejected. Queries execute as native T-SQL, so use SQL Server syntax such as `TOP (100)` rather than MongoDB syntax or a MongoDB-specific conversion.

Connection settings support SQL Server username/password logins, Windows NTLM username/password/domain credentials, and Microsoft Entra ID default credentials, service principals, access tokens, and username/password. NTLM requires explicit credentials and does not use the current Windows identity. The Entra username/password flow may be blocked by MFA or tenant policy; prefer default credentials or a service principal where appropriate. Access tokens expire and must be updated manually. Certificate- and asymmetric-key-mapped logins are not supported because SQL Server uses them for code signing rather than interactive connections. Passwords, client secrets, and access tokens are stored in the encrypted credential vault.
