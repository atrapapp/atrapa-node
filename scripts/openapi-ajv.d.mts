// Types for openapi-ajv.mjs.
export interface RequestToValidate {
  operationId: string;
  method: string;
  path: string;
  op: any;
  pathItem?: any;
  pathParams?: Record<string, unknown> | null;
  query?: Record<string, unknown>;
  body?: unknown;
  idempotencyKey?: string | null;
}
export interface OpenApiValidator {
  ajv: unknown;
  validateRef(ref: string, value: unknown, where?: string): void;
  validateSchema(schema: unknown, value: unknown, where?: string): void;
  validateRequest(req: RequestToValidate): void;
}
export declare function operationParameters(spec: any, pathItem: any, op: any): any[];
export declare function createValidator(spec: any): OpenApiValidator;
