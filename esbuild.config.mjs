import esbuild from 'esbuild';
import { builtinModules } from 'node:module';
const production = process.argv[2] === 'production';
// `punycode/` is a userland package import used by MongoDB's URL parser, not
// Node's `punycode` core module. Externalizing all built-in names also leaves
// that subpath unresolved inside Obsidian's Electron renderer. Bundle the npm
// package while keeping actual Node/Electron APIs external.
const externalBuiltins = builtinModules.filter((name) => name !== 'punycode');
await esbuild.build({ entryPoints: ['src/main.ts'], bundle: true, external: ['obsidian', 'electron', ...externalBuiltins], format: 'cjs', target: 'es2022', platform: 'node', outfile: 'main.js', sourcemap: !production, minify: production, logLevel: 'info' });
