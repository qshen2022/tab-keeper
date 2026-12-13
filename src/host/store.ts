// Sign-in details live in one file that only this user can read. They are never logged and never sent to the extension.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export type Tokens = { access: string; refresh: string; expiresAt: number; scopes: string[] };
export type Account = { clientId: string; subject: string; email: string | null; tokens: Tokens | null };
type Contents = { hostId: string; account: Account | null };

const LOCK_STALE_MS = 60_000;

/** Windows refuses to replace, open or delete a file while another program, such as a virus scanner, has it open. That passes quickly. */
async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let left = 40; ; left--) {
    try {
      return await work();
    } catch (e) {
      if (process.platform !== 'win32' || !left || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise(r => setTimeout(r, 50));
    }
  }
}

export class Store {
  readonly dir: string;
  private readonly file: string;
  constructor(dir: string) {
    this.dir = dir;
    this.file = path.join(dir, 'sign-in.json');
  }

  async read(): Promise<Contents> {
    try {
      return JSON.parse(await patiently(() => fs.readFile(this.file, 'utf8'))) as Contents;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      const fresh: Contents = { hostId: `urn:uuid:${randomUUID()}`, account: null };
      await this.write(fresh);
      return fresh;
    }
  }

  async saveAccount(account: Account | null): Promise<void> {
    await this.write({ ...(await this.read()), account });
  }

  private async write(contents: Contents): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.${randomUUID()}`;
    const handle = await fs.open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(contents, null, 1));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await patiently(() => fs.rename(temp, this.file));
  }

  /** One helper runs per Chrome profile. A refresh token works only once, so only one may refresh at a time. */
  async locked<T>(work: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const lock = path.join(this.dir, 'refresh.lock');
    for (;;) {
      try {
        await (await patiently(() => fs.open(lock, 'wx', 0o600))).close();
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const age = await fs.stat(lock).then(s => Date.now() - s.mtimeMs, () => 0);
        if (age > LOCK_STALE_MS) await patiently(() => fs.rm(lock, { force: true }));
        else await new Promise(r => setTimeout(r, 100));
      }
    }
    try {
      return await work();
    } finally {
      await patiently(() => fs.rm(lock, { force: true }));
    }
  }
}
