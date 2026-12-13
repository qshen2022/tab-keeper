// Puts the helper in its own folder and tells Chrome, for this user only, that tab-keeper may start it.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appDir, manifestFile, NAME, register, startFile, windows } from './places.mjs';

const dist = path.join(import.meta.dirname, '../dist');
const { key } = JSON.parse(fs.readFileSync(path.join(dist, 'extension/manifest.json'), 'utf8'));
// Chrome derives the extension's id from its public key: the first 32 hex digits of the hash, written with the letters a to p.
const id = [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');

// Prefer a link such as /opt/homebrew/bin/node: it keeps working after Node is updated, the real path does not.
const real = fs.realpathSync(process.execPath);
const link = (process.env.PATH ?? '').split(path.delimiter).map(d => path.join(d, windows ? 'node.exe' : 'node')).find(p => { try { return path.isAbsolute(p) && fs.realpathSync(p) === real; } catch { return false; } });
const usual = windows ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs/node.exe')] : ['/opt/homebrew/bin/node', '/usr/local/bin/node'];
const nodes = [...new Set([link ?? process.execPath, real, ...usual])];
const missing = 'tab-keeper: Node.js was not found. Run the install command again.';

const sh = s => `'${s.replaceAll("'", `'\\''`)}'`;
const shell = () => `#!/bin/sh
for node in ${nodes.map(sh).join(' ')}; do
  [ -x "$node" ] && exec "$node" ${sh(path.join(appDir, 'helper.mjs'))}
done
echo "${missing}" >&2
exit 127
`;
// In a batch file, % starts a variable even inside quotes. chcp makes it read paths in other alphabets as UTF-8; %~dp0 is the file's own folder.
const bat = s => `"${s.replaceAll('%', '%%')}"`;
const batch = () => ['@echo off', '"%SystemRoot%\\System32\\chcp.com" 65001 >nul',
  ...nodes.map(n => `if exist ${bat(n)} (${bat(n)} "%~dp0helper.mjs" & exit /b)`),
  `echo ${missing} >&2`, 'exit /b 127', ''].join('\r\n');

fs.mkdirSync(appDir, { recursive: true, mode: 0o700 });
fs.copyFileSync(path.join(dist, 'helper.mjs'), path.join(appDir, 'helper.mjs'));
fs.writeFileSync(startFile, windows ? batch() : shell());
fs.chmodSync(startFile, 0o700);
fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
fs.writeFileSync(manifestFile, JSON.stringify({ name: NAME, description: 'tab-keeper helper', path: startFile, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`] }, null, 2));
register();

console.log(`Installed the helper:
  ${appDir}
  ${manifestFile}

If tab-keeper is not in Chrome yet: open chrome://extensions, turn on Developer mode,
choose "Load unpacked", and pick this folder:
  ${path.join(dist, 'extension')}`);
