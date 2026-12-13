// The one-line installer downloads this file next to helper.mjs and runs it with the Node.js it just put in tab-keeper's folder.
import path from 'node:path';
import { install, remove } from '../helper.mjs';
import { appDir, removing, windows } from '../places.mjs';

if (removing) await remove();
else {
  install(path.join(import.meta.dirname, 'helper.mjs'), [path.join(appDir, windows ? 'node.exe' : 'node')]);
  console.log('Installed. Go back to tab-keeper in Chrome and choose "Check again".');
}
