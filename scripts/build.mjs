// Builds dist/extension (load this folder in Chrome) and dist/helper.mjs (the local helper, one file).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const from = path.join(root, 'src/extension'), to = path.join(root, 'dist/extension');
const json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const { version } = json(path.join(root, 'package.json'));

fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
fs.mkdirSync(to, { recursive: true });
for (const f of ['panel.html', 'panel.css', 'icons']) fs.cpSync(path.join(from, f), path.join(to, f), { recursive: true });
fs.writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ ...json(path.join(from, 'manifest.json')), version }, null, 2));

// One file holds both languages side by side, so a text cannot exist in only one of them.
for (const [i, locale] of ['en', 'zh_CN'].entries()) {
  const texts = Object.entries(json(path.join(from, 'messages.json'))).map(([name, both]) => [name, { message: both[i] }]);
  fs.mkdirSync(path.join(to, '_locales', locale), { recursive: true });
  fs.writeFileSync(path.join(to, '_locales', locale, 'messages.json'), JSON.stringify(Object.fromEntries(texts), null, 1));
}

const common = { bundle: true, format: 'esm', logLevel: 'warning', legalComments: 'eof' };
// The panel compares this with the running background worker, which keeps its old code until the extension is loaded again.
const build_id = String(Date.now()), BUILD = JSON.stringify(build_id);
await build({ ...common, define: { BUILD }, entryPoints: ['background.ts', 'panel.ts'].map(f => path.join(from, f)), outdir: to, target: 'chrome126' });
fs.writeFileSync(path.join(to, 'build.txt'), build_id);   // last, so a half-written folder is never taken for a new version
await build({ ...common, entryPoints: [path.join(root, 'src/host/main.ts')], outfile: path.join(root, 'dist/helper.mjs'), platform: 'node', target: 'node22', define: { VERSION: JSON.stringify(version) } });
console.log('Built dist/extension and dist/helper.mjs');
