// Types for public-spec.mjs (the openapi document is untyped JSON; `any` is deliberate there).
export declare const OPENAPI_PATH: string;
export declare const SOURCE_SPEC_PATH: string;
export declare function hasSourceSpec(): boolean;
export declare function renderPublicSpecText(source?: any): string;
export declare const HTTP_METHODS: string[];
export interface PublicOperation {
  operationId: string;
  method: 'GET' | 'POST' | 'DELETE' | 'PUT' | 'PATCH';
  path: string;
  op: any;
  pathItem: any;
}
export declare function isPublicPath(path: string): boolean;
export declare function loadSpec(path?: string): any;
export declare function publicSpec(spec?: any): any;
export declare function publicOperations(spec?: any): PublicOperation[];
