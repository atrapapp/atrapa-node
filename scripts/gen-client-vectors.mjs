// `npm run gen:client-vectors`: write test-vectors/client.json with its generator,
// test-vectors/generate-client-vectors.mjs (hand-maintained expectations, plain Node).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { VECTORS_DIR } from './layout.mjs';

const mod = await import(pathToFileURL(join(VECTORS_DIR, 'generate-client-vectors.mjs')).href);
writeFileSync(mod.CLIENT_VECTORS_PATH, mod.renderClientVectorsText());
console.log(`wrote ${mod.CLIENT_VECTORS_PATH}`);
