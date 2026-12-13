// Installs the helper built in this folder. It runs with the Node.js that is already on this computer.
import fs from 'node:fs';
import path from 'node:path';
import { install } from './helper.mjs';
import { appDir, manifestFile, windows } from './places.mjs';

const dist = path.join(import.meta.dirname, '../dist');
// Prefer a link such as /opt/homebrew/bin/node: it keeps working after Node is updated, the real path does not.
const real = fs.realpathSync(process.execPath);
const link = (process.env.PATH ?? '').split(path.delimiter).map(d => path.join(d, windows ? 'node.exe' : 'node')).find(p => { try { return path.isAbsolute(p) && fs.realpathSync(p) === real; } catch { return false; } });
const usual = windows ? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs/node.exe')] : ['/opt/homebrew/bin/node', '/usr/local/bin/node'];
install(path.join(dist, 'helper.mjs'), [...new Set([link ?? process.execPath, real, ...usual])]);

console.log(`Installed the helper:
  ${appDir}
  ${manifestFile}

If tab-keeper is not in Chrome yet: open chrome://extensions, turn on Developer mode,
choose "Load unpacked", and pick this folder:
  ${path.join(dist, 'extension')}`);
