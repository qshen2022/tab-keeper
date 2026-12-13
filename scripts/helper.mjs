// Installs and removes the helper on this computer. Used from this folder (install.mjs, uninstall.mjs) and by the one-line installer (release/setup.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { Auth } from '../src/host/auth.ts';
import { OPENAI } from '../src/host/endpoints.ts';
import { Store } from '../src/host/store.ts';
import { appDir, manifestFile, NAME, register, startFile, unregister, windows } from './places.mjs';

// Only these extensions may start the helper: the one built from this folder (its id comes from "key" in manifest.json), and the one in the Chrome Web Store.
const EXTENSIONS = ['jalbnffgecgdomelgkolkhgoffbnjkbe', 'mdklnpdkciekgaadhebdjmgnhndkfghc'];

const missing = 'tab-keeper: Node.js was not found. Run the install command again.';
const sh = s => `'${s.replaceAll("'", `'\\''`)}'`;
const shell = nodes => `#!/bin/sh
for node in ${nodes.map(sh).join(' ')}; do
  [ -x "$node" ] && exec "$node" ${sh(path.join(appDir, 'helper.mjs'))}
done
echo "${missing}" >&2
exit 127
`;
// In a batch file, % starts a variable even inside quotes. chcp makes it read paths in other alphabets as UTF-8; %~dp0 is the file's own folder.
const bat = s => `"${s.replaceAll('%', '%%')}"`;
const batch = nodes => ['@echo off', '"%SystemRoot%\\System32\\chcp.com" 65001 >nul',
  ...nodes.map(n => `if exist ${bat(n)} (${bat(n)} "%~dp0helper.mjs" & exit /b)`),
  `echo ${missing} >&2`, 'exit /b 127', ''].join('\r\n');

/** Puts the helper in its own folder and tells Chrome, for this user only, that tab-keeper may start it with the first of these Nodes that exists. */
export function install(helper, nodes) {
  fs.mkdirSync(appDir, { recursive: true, mode: 0o700 });
  fs.copyFileSync(helper, path.join(appDir, 'helper.mjs'));
  fs.writeFileSync(startFile, windows ? batch(nodes) : shell(nodes));
  fs.chmodSync(startFile, 0o700);
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  fs.writeFileSync(manifestFile, JSON.stringify({ name: NAME, description: 'tab-keeper helper', path: startFile, type: 'stdio', allowed_origins: EXTENSIONS.map(id => `chrome-extension://${id}/`) }, null, 2));
  register();
}

/** Signs out of ChatGPT, then removes everything the installer and the helper put on this computer. */
export async function remove() {
  if (fs.existsSync(path.join(appDir, 'sign-in.json'))) {
    const signedOut = await new Auth(OPENAI, new Store(appDir), '').signOut().then(r => r.revoked, () => false);
    if (!signedOut) console.log('OpenAI did not confirm the sign-out. You can disconnect tab-keeper in ChatGPT settings.');
  }
  unregister();
  for (const f of ['helper.mjs', 'sign-in.json', 'refresh.lock', 'node', 'node.exe']) fs.rmSync(path.join(appDir, f), { force: true });
  for (const f of [startFile, manifestFile]) fs.rmSync(f, { force: true });
  try { fs.rmdirSync(appDir); } catch { /* not empty or already gone */ }
  console.log('Removed the helper. To remove the extension, open chrome://extensions. That also deletes your saved tabs, so export them first.');
}
