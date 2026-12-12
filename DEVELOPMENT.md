# Development

Requirements: Node.js and npm. Run `npm install`, `npm run check`, and `npm run build`. `npm run dev` creates an unminified bundle with a source map. The SQL compiler is intentionally isolated from Obsidian UI code so compiler tests can run without a vault or live MongoDB.

The project currently lacks completed unit and integration coverage. MongoDB integration tests should use an isolated disposable MongoDB service; unit tests should assert generated pipelines and rejection behavior without requiring a server.
