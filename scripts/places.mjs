// Where things go on this computer, for both install and uninstall. The two flags exist so tests never touch the real places.
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const support = path.join(os.homedir(), 'Library/Application Support');
const { values } = parseArgs({ options: { 'app-dir': { type: 'string' }, 'chrome-dir': { type: 'string' } } });
export const NAME = 'com.tabkeeper.helper';
export const appDir = path.resolve(values['app-dir'] ?? path.join(support, 'tab-keeper'));
export const manifestFile = path.join(path.resolve(values['chrome-dir'] ?? path.join(support, 'Google/Chrome')), 'NativeMessagingHosts', `${NAME}.json`);
if (process.platform !== 'darwin') {
  console.error('This version of the helper only supports macOS.');
  process.exit(1);
}
