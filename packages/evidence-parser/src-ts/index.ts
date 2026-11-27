/**
 * Package entry point.
 *
 * Exists so `main`/`types` can point at a module rather than at a specific file.
 * When `main` named `parse.ts`, the `./wasm` subpath export resolved as
 * `parse.ts/wasm` and the production build failed with ENOTDIR — a package
 * layout problem that typecheck and tests both missed because they resolve
 * `exports` differently from Vite's production resolver.
 */
export * from "./parse";
export * from "./sanitize";
