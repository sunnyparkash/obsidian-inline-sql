# Security

- Queries require an explicit click; SQL source is not executed automatically.
- Only one `SELECT` statement is accepted. MongoDB receives a bounded aggregation `$limit`; SQL Server receives an injected or clamped `TOP`/`FETCH` row limit.
- MongoDB connection settings must not include username/password in the URI.
- Saved passwords are encrypted with AES-GCM using a PBKDF2-derived key from a user-chosen master password. Only ciphertext is stored in plugin settings. The key remains in memory while unlocked and is discarded when locked or when Obsidian closes.
- The master password is not stored. If it is lost, encrypted passwords cannot be recovered. This protects plugin settings while the vault is locked; it does not protect against malware, a compromised Obsidian process, or someone inspecting the plugin while the vault is unlocked.
- Electron `safeStorage` cannot be called directly by plugins because it is a main-process API; this password vault uses the renderer's Web Crypto API instead.
- Use a read-only MongoDB account and TLS for remote servers. The driver retains certificate validation defaults.
- Table cells use DOM text content, not HTML injection.
- Do not log database URIs or credentials.

This prototype has not received a security audit and should not be treated as production-ready.
