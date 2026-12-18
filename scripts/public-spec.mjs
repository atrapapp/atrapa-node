// The OpenAPI description the SDKs are built and tested against: openapi.json (OPENAPI_PATH, see layout.mjs).
// It is the public surface of the Atrapa API: every path under /v1, the webhooks (event payloads) and
// only the components those reach. Routes outside /v1 (and operations not meant for API-key clients) are not
// part of the SDKs and are left out.
//
// `npm run gen:spec` writes openapi.json from the API's full description (SOURCE_SPEC_PATH), which is
// maintained with the API and is not part of this repository. test/generated.test.ts compares the two whenever
// the full description is present.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { OPENAPI_PATH, SHARED_ROOT, STANDALONE } from './layout.mjs';

/** The public description shipped with the SDKs (generated, committed). */
export { OPENAPI_PATH };

/** The API's full description (maintained with the API; absent from this repository). */
export const SOURCE_SPEC_PATH = join(SHARED_ROOT, '..', 'openapi.yaml');

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Parses a description (YAML or JSON; JSON is YAML too). */
export function loadSpec(path = OPENAPI_PATH) {
  return parse(readFileSync(path, 'utf8'));
}

/** True when the API's full description is available (never in this repository). */
export function hasSourceSpec() {
  return !STANDALONE && existsSync(SOURCE_SPEC_PATH);
}

/** Every `#/components/<section>/<name>` reachable from `root`. */
function collectRefs(root, spec) {
  const seen = new Set();
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      stack.push(...node);
    } else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string' && value.startsWith('#/components/')) {
          if (!seen.has(value)) {
            seen.add(value);
            const [, , section, name] = value.split('/');
            const target = spec.components?.[section]?.[name];
            if (!target) throw new Error(`Unresolved $ref ${value}`);
            stack.push(target);
          }
        } else {
          stack.push(value);
        }
      }
    }
  }
  return seen;
}

/** True for a path the SDKs expose: under `/v1/` (other routes do not take an API key). */
export function isPublicPath(path) {
  return path.startsWith('/v1/') && !path.startsWith('/app/');
}

/** A path item without operations not meant for API-key clients (none exist under /v1 today; defensive). */
function publicPathItem(item) {
  const out = {};
  for (const [key, value] of Object.entries(item)) {
    if (HTTP_METHODS.includes(key) && (value?.tags ?? []).includes('dashboard')) continue;
    out[key] = value;
  }
  return out;
}

/** The public spec: /v1 paths + webhooks + the components they use. Everything else is dropped. */
export function publicSpec(spec = loadSpec()) {
  const paths = Object.fromEntries(
    Object.entries(spec.paths ?? {})
      .filter(([p]) => isPublicPath(p))
      .map(([p, item]) => [p, publicPathItem(item)]),
  );
  const roots = { paths, webhooks: spec.webhooks ?? {}, security: spec.security ?? [] };
  const refs = collectRefs(roots, spec);
  const components = {};
  for (const ref of refs) {
    const [, , section, name] = ref.split('/');
    components[section] ??= {};
    components[section][name] = spec.components[section][name];
  }
  // The API-key security scheme is used by every /v1 operation (top-level `security`).
  components.securitySchemes = { apiKey: spec.components.securitySchemes.apiKey };
  for (const section of Object.keys(components)) {
    components[section] = Object.fromEntries(Object.entries(components[section]).sort(([a], [b]) => a.localeCompare(b)));
  }
  return {
    openapi: spec.openapi,
    info: spec.info,
    servers: spec.servers,
    security: spec.security,
    paths,
    webhooks: spec.webhooks,
    components,
  };
}

/** Every public operation: `{ operationId, method, path }`, in document order. */
export function publicOperations(spec = loadSpec()) {
  const out = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    if (!isPublicPath(path)) continue;
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;
      if ((op.tags ?? []).includes('dashboard')) continue;
      out.push({ operationId: op.operationId, method: method.toUpperCase(), path, op, pathItem: item });
    }
  }
  return out;
}

/**
 * The text of openapi.json: publicSpec() of the full description, with the info paragraph about the routes
 * outside /v1 removed (it does not apply to the public surface; the API reference does the same).
 */
export function renderPublicSpecText(source = loadSpec(SOURCE_SPEC_PATH)) {
  const spec = publicSpec(source);
  spec.info = {
    ...spec.info,
    description: String(spec.info.description ?? '').replace(/ `\/app` \(tag `dashboard`\)[^\n]*/, ''),
  };
  return JSON.stringify(spec, null, 2) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = renderPublicSpecText();
  writeFileSync(OPENAPI_PATH, text);
  console.log(`wrote ${OPENAPI_PATH} (${text.length} bytes)`);
}
