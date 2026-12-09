import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { closePool } from '../src/db/pool.js';

const app = await buildApp({ logger: false });

try {
  await app.ready();
  const document = app.swagger();
  const output = path.resolve(process.cwd(), 'openapi.json');
  await writeFile(output, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  console.log(`[openapi] documento generado en ${output}`);
} catch (error) {
  console.error('[openapi] error:', error);
  process.exitCode = 1;
} finally {
  await app.close();
  await closePool();
}
