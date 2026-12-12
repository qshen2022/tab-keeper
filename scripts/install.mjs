// Puts the helper in its own folder and tells Chrome, for this user only, that tab-keeper may start it.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appDir, manifestFile, NAME } from './places.mjs';

const dist = path.join(import.meta.dirname, '../dist');
const { key } = JSON.parse(fs.readFileSync(path.join(dist, 'extension/manifest.json'), 'utf8'));
// Chrome derives the extension's id from its public key: the first 32 hex digits of the hash, written with the letters a to p.
const id = [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');

// Prefer a link such as /opt/homebrew/bin/node: it keeps working after Node is updated, the real path does not.
const real = fs.realpathSync(process.execPath);
const node = (process.env.PATH ?? '').split(path.delimiter).map(d => path.join(d, 'node')).find(p => { try { return path.isAbsolute(p) && fs.realpathSync(p) === real; } catch { return false; } }) ?? process.execPath;
const quote = s => `'${s.replaceAll("'", `'\\''`)}'`;

fs.mkdirSync(appDir, { recursive: true, mode: 0o700 });
fs.copyFileSync(path.join(dist, 'helper.mjs'), path.join(appDir, 'helper.mjs'));
const start = path.join(appDir, 'start.sh');
fs.writeFileSync(start, `#!/bin/sh
for node in ${[...new Set([node, '/opt/homebrew/bin/node', '/usr/local/bin/node'])].map(quote).join(' ')}; do
  [ -x "$node" ] && exec "$node" ${quote(path.join(appDir, 'helper.mjs'))}
done
echo "tab-keeper: Node.js was not found. Run the install command again." >&2
exit 127
`);
fs.chmodSync(start, 0o700);
fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
fs.writeFileSync(manifestFile, JSON.stringify({ name: NAME, description: 'tab-keeper helper', path: start, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }, null, 2));

console.log(`Installed the helper:
  ${appDir}
  ${manifestFile}

If tab-keeper is not in Chrome yet: open chrome://extensions, turn on Developer mode,
choose "Load unpacked", and pick this folder:
  ${path.join(dist, 'extension')}`);
