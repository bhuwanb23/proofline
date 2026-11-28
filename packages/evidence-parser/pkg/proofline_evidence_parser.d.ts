/* tslint:disable */
/* eslint-disable */

/**
 * Parses an Istanbul/NYC `json-summary` coverage report against a diff.
 *
 * `diff_file_paths_json` is a JSON array of paths the diff touched, e.g.
 * `["src/auth/login.ts"]`. Intersecting the report with the diff is the whole
 * point: a repository at 94% overall says nothing about the one file this
 * handoff is about.
 *
 * Returns `{ ok: true, stats }` or `{ ok: false, error }`. Never panics — a
 * malformed report is a user pasting the wrong file, which is a normal event
 * and must not take down the parse of the rest of the evidence.
 */
export function parse_coverage_report(json_input: string, diff_file_paths_json: string): any;

/**
 * Main entry point. Never panics: every failure becomes a `parseErrors` entry.
 */
export function parse_evidence(diff_text: string, test_output: string): any;

export function supported_formats(): any;

export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly parse_coverage_report: (a: number, b: number, c: number, d: number) => any;
    readonly parse_evidence: (a: number, b: number, c: number, d: number) => any;
    readonly supported_formats: () => any;
    readonly version: (a: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
