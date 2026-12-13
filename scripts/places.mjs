// Where things go on this computer, for both install and remove. The two folder flags exist so tests never touch the real places.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

export const windows = process.platform === 'win32';
if (!windows && process.platform !== 'darwin') {
  console.error('This version of the helper only supports macOS and Windows.');
  process.exit(1);
}
const support = windows ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData/Local') : path.join(os.homedir(), 'Library/Application Support');
const { values } = parseArgs({ options: { 'app-dir': { type: 'string' }, 'chrome-dir': { type: 'string' }, remove: { type: 'boolean' } } });
export const removing = values.remove === true;
export const NAME = 'com.tabkeeper.helper';
export const appDir = path.resolve(values['app-dir'] ?? path.join(support, 'tab-keeper'));
export const startFile = path.join(appDir, windows ? 'start.bat' : 'start.sh');
// On Windows, Chrome finds this file through the registry, which is one place for all of this user's Chrome profiles: --chrome-dir changes nothing there.
export const manifestFile = windows ? path.join(appDir, `${NAME}.json`) : path.join(path.resolve(values['chrome-dir'] ?? path.join(support, 'Google/Chrome')), 'NativeMessagingHosts', `${NAME}.json`);

const KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NAME}`;
const reg = (...args) => execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/reg.exe'), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const registered = () => { try { return reg('query', KEY, '/ve'); } catch { return null; } };
export const register = () => { if (windows) reg('add', KEY, '/ve', '/t', 'REG_SZ', '/d', manifestFile, '/f'); };
export const unregister = () => { if (windows && registered() !== null) reg('delete', KEY, '/f'); };
