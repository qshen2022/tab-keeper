import path from 'node:path';
import { OPENAI } from './endpoints.ts';
import { serve } from './serve.ts';

declare const VERSION: string;

// The installer puts this file in tab-keeper's own folder; the sign-in file goes next to it.
await serve({ endpoints: OPENAI, dir: path.dirname(import.meta.filename), version: VERSION, input: process.stdin, output: process.stdout });
process.exit(0);
