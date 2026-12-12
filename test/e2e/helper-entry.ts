// The real helper, pointed at the fake OpenAI. Only the test builds this; the installed helper has no such switch.
import path from 'node:path';
import type { Endpoints } from '../../src/host/endpoints.ts';
import { serve } from '../../src/host/serve.ts';

declare const ENDPOINTS: Endpoints;
await serve({ endpoints: ENDPOINTS, dir: path.dirname(import.meta.filename), version: 'test', input: process.stdin, output: process.stdout });
process.exit(0);
