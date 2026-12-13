// Signs out of ChatGPT, then removes everything the installer and the helper put on this computer.
import fs from 'node:fs';
import { appDir, manifestFile, startFile, unregister } from './places.mjs';

if (fs.existsSync(`${appDir}/sign-in.json`)) {
  try {
    const [{ Auth }, { OPENAI }, { Store }] = await Promise.all([import('../src/host/auth.ts'), import('../src/host/endpoints.ts'), import('../src/host/store.ts')]);
    if (!(await new Auth(OPENAI, new Store(appDir), '').signOut()).revoked) throw new Error('not confirmed');
  } catch {
    console.log('OpenAI did not confirm the sign-out. You can disconnect tab-keeper in ChatGPT settings.');
  }
}
unregister();
for (const f of ['helper.mjs', 'sign-in.json', 'refresh.lock']) fs.rmSync(`${appDir}/${f}`, { force: true });
for (const f of [startFile, manifestFile]) fs.rmSync(f, { force: true });
try { fs.rmdirSync(appDir); } catch { /* not empty or already gone */ }
console.log('Removed the helper. To remove the extension, open chrome://extensions. That also deletes your saved tabs, so export them first.');
