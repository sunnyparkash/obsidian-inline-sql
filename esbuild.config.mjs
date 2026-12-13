import esbuild from 'esbuild';
const production = process.argv[2] === 'production';
await esbuild.build({ entryPoints: ['src/main.ts'], bundle: true, external: ['obsidian', 'electron'], format: 'cjs', target: 'es2022', platform: 'node', outfile: 'main.js', sourcemap: !production, minify: production, logLevel: 'info' });
