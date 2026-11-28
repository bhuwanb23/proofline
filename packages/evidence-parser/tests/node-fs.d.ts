/**
 * Minimal typings for the one Node builtin this package's tests use.
 *
 * The package tsconfig sets `"types": []` on purpose — the parser runs in a
 * browser and must not acquire Node-isms. A single test needs `readFileSync` to
 * hand WASM bytes to the loader (the URL path does not work under vitest), so
 * the declaration is scoped to `tests/` rather than adding @types/node, which
 * would let Node globals leak into `src-ts/` where they would be wrong.
 */
declare module "node:fs" {
  export function readFileSync(path: URL | string): Uint8Array;
}
