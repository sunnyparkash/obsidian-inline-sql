# Architecture

`src/main.ts` owns Obsidian lifecycle, settings, explicit block execution, and result rendering. `src/compiler/mongodb-compiler.ts` compiles the MongoDB SQL subset to aggregation pipelines. `src/compiler/mssql-query.ts` validates single-select T-SQL and applies a server-side row cap before the `mssql` adapter executes it through Tedious. Database selection happens per connection or through the block's `db=` override.

MongoDB pipelines and SQL Server queries both enforce row caps before results reach the renderer. Connections use bounded connection and query timeouts. Write statements and multiple statements are rejected, and connections must be marked read-only.

`CredentialVault` derives an AES-256-GCM key from the user-entered master password with PBKDF2 and a random stored salt. Each credential uses a fresh random nonce; the plugin stores only ciphertext and nonce in its settings. The key stays in memory while unlocked and is discarded when locked or when Obsidian closes. Electron `safeStorage` cannot be invoked directly from plugin renderer code because Electron exposes it in the main process.
