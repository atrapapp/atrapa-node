import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VECTORS_DIR } from './helpers.js';
import { GENERATED_PATH, renderTypes } from '../scripts/gen-types.mjs';
import { PACKAGE_ROOT, SHARED_ROOT, STANDALONE } from '../scripts/layout.mjs';
import { renderVectorsText, VECTORS_PATH } from '../scripts/gen-request-vectors.mjs';
import { hasSourceSpec, OPENAPI_PATH, renderPublicSpecText } from '../scripts/public-spec.mjs';

// The signature vectors are generated with the API's own signing code (the generator is maintained with the API
// and is not part of this repository); the Python suite recomputes every signed case.
const SIGNATURE_GENERATOR = pathToFileURL(join(VECTORS_DIR, 'generate-signature-vectors.ts'));
const HAS_SIGNATURE_GENERATOR = existsSync(SIGNATURE_GENERATOR);

// Fails when the API's full description changed and openapi.json was not regenerated. Only where that
// description exists; this repository carries openapi.json alone.
describe.skipIf(!hasSourceSpec())('openapi.json is up to date with the API description', () => {
  it('openapi.json (run `npm run gen:spec`)', () => {
    const committed = readFileSync(OPENAPI_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(committed === renderPublicSpecText(), 'openapi.json is stale: run `npm run gen:spec`').toBe(true);
  });
});

// Fails when openapi.json changed and the committed artefacts were not regenerated.
describe('generated artefacts are up to date with openapi.json', () => {
  it('src/generated/openapi.ts (run `npm run gen`)', async () => {
    const fresh: string = await renderTypes();
    const committed = readFileSync(GENERATED_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(committed === fresh, 'src/generated/openapi.ts is stale: run `npm run gen`').toBe(true);
  }, 60_000);

  it('test-vectors/requests.json (run `npm run gen:vectors`)', () => {
    const fresh: string = renderVectorsText();
    const committed = readFileSync(VECTORS_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(committed === fresh, 'test-vectors/requests.json is stale: run `npm run gen:vectors`').toBe(true);
  });

  it('test-vectors/client.json (run `npm run gen:client-vectors`)', async () => {
    // A computed specifier: the generator is plain JS outside this package's TypeScript project.
    const generator = pathToFileURL(join(VECTORS_DIR, 'generate-client-vectors.mjs'));
    const mod = (await import(generator.href)) as {
      CLIENT_VECTORS_PATH: string;
      renderClientVectorsText(): string;
    };
    const committed = readFileSync(mod.CLIENT_VECTORS_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(committed === mod.renderClientVectorsText(), 'test-vectors/client.json is stale').toBe(true);
  });

  // Regenerated in memory with the API's own signing code (read-only import), where it is available.
  it.skipIf(!HAS_SIGNATURE_GENERATOR)('test-vectors/signature.json (run generate-signature-vectors.ts)', async () => {
    const mod = (await import(SIGNATURE_GENERATOR.href)) as {
      SIGNATURE_VECTORS_PATH: string;
      renderSignatureVectorsText(): string;
    };
    expect(mod.SIGNATURE_VECTORS_PATH).toBe(join(VECTORS_DIR, 'signature.json'));
    const committed = readFileSync(mod.SIGNATURE_VECTORS_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(committed === mod.renderSignatureVectorsText(), 'test-vectors/signature.json is stale or was edited by hand').toBe(true);
  });
});

// Both SDK suites read ONE copy of the shared vectors (test-vectors/ under SHARED_ROOT, see layout.mjs); a second
// copy would let them drift. The Python package is checked too when its source is present.
describe('shared vectors have a single copy', () => {
  const SKIP = new Set(['node_modules', 'dist', 'coverage', '.git', '.venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache']);
  const NAMES = new Set(['signature.json', 'client.json', 'requests.json']);
  function find(dir: string, out: string[]): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && !entry.name.startsWith('.venv')) find(join(dir, entry.name), out);
      } else if (NAMES.has(entry.name)) out.push(join(dir, entry.name));
    }
    return out;
  }
  it('this suite reads test-vectors/ and there is no other copy', () => {
    expect(VECTORS_DIR).toBe(join(SHARED_ROOT, 'test-vectors'));
    for (const name of NAMES) expect(existsSync(join(VECTORS_DIR, name)), name).toBe(true);
    expect(find(PACKAGE_ROOT, []).filter((path) => dirname(path) !== VECTORS_DIR)).toEqual([]);
    const python = join(SHARED_ROOT, 'python');
    if (!STANDALONE && existsSync(python)) {
      expect(find(python, [])).toEqual([]);
      // The Python suite loads the same three files from the same folder.
      const pyHelpers = readFileSync(join(python, 'tests', 'helpers.py'), 'utf8');
      expect(pyHelpers).toContain('VECTORS_DIR = SHARED_ROOT / "test-vectors"');
      for (const name of NAMES) expect(pyHelpers).toContain(`(VECTORS_DIR / "${name}")`);
    }
  });
});

// The publish checklist names exactly what `npm pack` ships: in this package's README (Development) and in the
// README of SHARED_ROOT when that is not the package root.
const CHECKLISTS = [join(PACKAGE_ROOT, 'README.md'), ...(STANDALONE ? [] : [join(SHARED_ROOT, 'README.md')])];
describe('publish checklist', () => {
  it.each(CHECKLISTS)('%s lists every entry of package.json "files" (including NOTICE)', (path) => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { files: string[] };
    const readme = readFileSync(path, 'utf8');
    const line = /npm pack --dry-run\s+# check: (.+) only/.exec(readme);
    expect(line, `checklist line not found in ${path}`).not.toBeNull();
    const listed = line![1]!.split(',').map((s) => s.trim().replace(/\/$/, ''));
    expect(listed.sort()).toEqual([...pkg.files, 'package.json'].sort());
    expect(listed).toContain('NOTICE');
  });
});
