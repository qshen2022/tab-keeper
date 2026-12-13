// Makes everything a release needs: dist/release (files for a GitHub release) and dist/tab-keeper-<version>.zip (for the Chrome Web Store).
// --base <address> is for testing the installers before a release exists.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const root = path.join(import.meta.dirname, '..'), dist = path.join(root, 'dist'), out = path.join(dist, 'release');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const { values } = parseArgs({ options: { base: { type: 'string' } } });
const base = values.base ?? `https://github.com/qshen2022/tab-keeper/releases/download/v${version}`;

// To update Node.js, change the version and copy the new sums from https://nodejs.org/dist/v<version>/SHASUMS256.txt
const NODE = '26.15.0';
const SUMS = {
  DARWIN_ARM64: '301ba5407ac685098145d542eebcba79937595064d4b65a57a94321821c2cf1f',   // darwin-arm64.tar.xz
  DARWIN_X64: '6ea62e191315c53c3151e0e28ea4bf7c170b72872774d34f9d7176b5f411aa22',     // darwin-x64.tar.xz
  WIN_X64: '879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53',        // win-x64.zip
  WIN_ARM64: 'bc314197252db356d936f0e3d9c5e6f7fe3440769d1e34360994dae99cbdf32b',      // win-arm64.zip
};

execFileSync(process.execPath, [path.join(import.meta.dirname, 'build.mjs')], { stdio: 'inherit' });
fs.mkdirSync(out);
fs.copyFileSync(path.join(dist, 'helper.mjs'), path.join(out, 'helper.mjs'));
await build({ entryPoints: [path.join(import.meta.dirname, 'release/setup.mjs')], outfile: path.join(out, 'setup.mjs'), bundle: true, format: 'esm', platform: 'node', target: 'node22', legalComments: 'eof', logLevel: 'warning' });
const sum = f => createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex');
const fill = { NODE, BASE: base, SETUP: sum('setup.mjs'), HELPER: sum('helper.mjs'), ...SUMS };
for (const f of ['install.sh', 'install.ps1']) {
  fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(import.meta.dirname, 'release', f), 'utf8').replaceAll('\r\n', '\n').replace(/@([A-Z0-9_]+)@/g, (_, name) => fill[name]));
}

// The store gives the extension its own id and refuses a manifest that brings a key.
const store = path.join(dist, 'store'), zip = path.join(dist, `tab-keeper-${version}.zip`);
fs.cpSync(path.join(dist, 'extension'), store, { recursive: true });
const { key: _, ...manifest } = JSON.parse(fs.readFileSync(path.join(store, 'manifest.json'), 'utf8'));
fs.writeFileSync(path.join(store, 'manifest.json'), JSON.stringify(manifest, null, 2));
execFileSync('zip', ['-qrX', zip, '.'], { cwd: store });
console.log(`Made dist/release and ${path.relative(root, zip)}`);
