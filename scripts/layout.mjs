// Where the package's shared inputs live: openapi.json and test-vectors/ (the request, client and signature
// vectors that the Python SDK's tests run too).
//
// They are read from the package root when it holds test-vectors/ (this repository), otherwise from the parent
// folder of the package root.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The folder of package.json. */
export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** True when the shared files are at the package root. */
export const STANDALONE = existsSync(join(PACKAGE_ROOT, 'test-vectors'));

/** The folder that holds openapi.json and test-vectors/. */
export const SHARED_ROOT = STANDALONE ? PACKAGE_ROOT : join(PACKAGE_ROOT, '..');

export const VECTORS_DIR = join(SHARED_ROOT, 'test-vectors');
export const OPENAPI_PATH = join(SHARED_ROOT, 'openapi.json');
