// Ajv (JSON Schema 2020-12, the dialect of OpenAPI 3.1) over the components of openapi.json.
// Used by the vector generator and by the tests to validate SDK requests and example responses.
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';

const addFormats = /** @type {(ajv: Ajv2020) => Ajv2020} */ (addFormatsModule.default ?? addFormatsModule);

function resolveParam(spec, param) {
  if (param.$ref) {
    const name = param.$ref.split('/').pop();
    return spec.components.parameters[name];
  }
  return param;
}

/** All parameters of an operation (path-item level + operation level), resolved. */
export function operationParameters(spec, pathItem, op) {
  return [...(pathItem?.parameters ?? []), ...(op.parameters ?? [])].map((p) => resolveParam(spec, p));
}

export function createValidator(spec) {
  const ajv = addFormats(new Ajv2020({ strict: false, allErrors: true }));
  ajv.addSchema({ $id: 'openapi', components: spec.components });
  const cache = new Map();

  function compile(schema) {
    const key = JSON.stringify(schema);
    let fn = cache.get(key);
    if (!fn) {
      fn = ajv.compile(schema);
      cache.set(key, fn);
    }
    return fn;
  }

  /** Rewrite local refs so a fragment of the spec can be compiled against the `openapi` schema. */
  function rebase(schema) {
    return JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', '"openapi#/components/'));
  }

  function check(schema, value, where) {
    const fn = compile(rebase(schema));
    if (!fn(value)) {
      throw new Error(`${where} does not match openapi.json: ${ajv.errorsText(fn.errors, { dataVar: where })}`);
    }
  }

  return {
    ajv,
    /** Validate `value` against `#/components/schemas/X` (or any local ref). */
    validateRef(ref, value, where = 'value') {
      check({ $ref: ref }, value, where);
    },
    validateSchema(schema, value, where = 'value') {
      check(schema, value, where);
    },
    /**
     * Validate an SDK request against the operation: every path/query parameter and the
     * Idempotency-Key header against its parameter schema, required parameters present, no unknown
     * query parameters, and the JSON body against the request body schema.
     */
    validateRequest({ operationId, method, path, op, pathItem, pathParams = {}, query = {}, body = null, idempotencyKey = null }) {
      const item = pathItem ?? spec.paths[path];
      const params = operationParameters(spec, item, op);
      const where = `${operationId} (${method} ${path})`;
      for (const p of params) {
        const source = p.in === 'path' ? pathParams : p.in === 'query' ? query : p.in === 'header' && p.name === 'Idempotency-Key' ? { [p.name]: idempotencyKey ?? undefined } : {};
        const value = source[p.name];
        if (value === undefined || value === null) {
          if (p.required) throw new Error(`${where}: missing required ${p.in} parameter ${p.name}`);
          continue;
        }
        // Query values travel as strings; compare against the schema with numbers restored.
        let typed = value;
        if (p.schema?.type === 'integer' && typeof value === 'string' && /^-?\d+$/.test(value)) typed = Number(value);
        else if (p.schema?.type === 'boolean' && (value === 'true' || value === 'false')) typed = value === 'true';
        check(p.schema ?? {}, typed, `${where} ${p.in} ${p.name}`);
      }
      const known = new Set(params.filter((p) => p.in === 'query').map((p) => p.name));
      for (const name of Object.keys(query)) {
        if (!known.has(name)) throw new Error(`${where}: unknown query parameter ${name}`);
      }
      const bodySchema = op.requestBody?.content?.['application/json']?.schema;
      if (body !== null && body !== undefined) {
        if (!bodySchema) throw new Error(`${where}: sends a body, openapi defines none`);
        check(bodySchema, body, `${where} body`);
      } else if (op.requestBody?.required) {
        throw new Error(`${where}: request body is required`);
      }
      if (method === 'POST' && idempotencyKey !== null) {
        const declared = params.some((p) => p.in === 'header' && p.name === 'Idempotency-Key');
        if (!declared) throw new Error(`${where}: sends Idempotency-Key but openapi does not declare it`);
      }
    },
  };
}
