/**
 * Instantiates the WASM parser in Node and installs it into the TS loader.
 *
 * Kept as a separate .mjs file on purpose: `wasm-pack --target web` emits an ES
 * module with top-level await, and `tsx` compiles its TypeScript inputs to CJS
 * by default. A `require()` of that glue from a CJS-compiled script fails with
 * ERR_REQUIRE_ASYNC_MODULE, and because the failure happens inside a dynamic
 * import it can present as a SILENT exit rather than a stack trace — which is
 * exactly how this cost an hour. Loading through a real .mjs entry point means
 * Node's native ESM loader handles the glue, and nothing in the TypeScript
 * harness has to.
 *
 * Nothing here runs in the browser — the app uses `initWasmParser()`.
 */
import { readFileSync } from "node:fs";

const PKG = new URL("../packages/evidence-parser/pkg/", import.meta.url);

/**
 * @param {{ __installWasmModuleForTest: (m: unknown) => void }} wasmModule
 *   The module OBJECT imported statically by the TypeScript caller. It must be
 *   the same object `parseWithBestEngine` closes over — under tsx a second
 *   dynamic `import()` of the same specifier can resolve to a different
 *   instance, and installing the module into that copy makes every parse fall
 *   back to the TypeScript engine while the harness reports "wasm loaded".
 */
export async function loadWasmForNode(wasmModule) {
  const mod = await import(new URL("proofline_evidence_parser.js", PKG).href);
  const bytes = readFileSync(new URL("proofline_evidence_parser_bg.wasm", PKG));
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

  await mod.default({ module_or_path: buffer });
  wasmModule.__installWasmModuleForTest(mod);
  return true;
}
