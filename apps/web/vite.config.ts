import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * `@proofline/evidence-parser` is aliased to its TypeScript reference
 * implementation, not to `pkg/` (the generated WASM output).
 *
 * That is a deliberate ordering choice, not an oversight. `pkg/` only exists
 * after `pnpm build:wasm`, which needs a Rust toolchain — so aliasing it means
 * a fresh clone cannot even run `vite dev` until Rust is installed. The TS
 * parser is a complete, tested implementation; the WASM build can be swapped in
 * behind the same interface when it is available, and the parity suite is what
 * proves the swap is safe. See `packages/evidence-parser/README.md`.
 */

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}/src`, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@proofline/shared-types": pkg("shared-types"),
      "@proofline/firebase-layer": pkg("firebase-layer"),
      "@proofline/ui": pkg("ui"),
      // Subpath aliases MUST come before the bare one: Vite's alias matcher is
      // substring-based and first-match-wins, so `@proofline/evidence-parser`
      // was swallowing `@proofline/evidence-parser/wasm` and resolving it as
      // `parse.ts/wasm` (ENOTDIR) — a failure that only appears in `vite build`,
      // never in tsc or vitest, because neither uses this resolver.
      "@proofline/evidence-parser/wasm": fileURLToPath(
        new URL("../../packages/evidence-parser/src-ts/wasm.ts", import.meta.url)
      ),
      "@proofline/evidence-parser": fileURLToPath(
        new URL("../../packages/evidence-parser/src-ts/parse.ts", import.meta.url)
      ),
    },
  },
  build: {
    /**
     * Firebase is ~700 kB of the bundle and is needed by every authenticated
     * route, but not by the first paint. Splitting it into vendor chunks means
     * the shell renders from cache while the SDK streams in, instead of the
     * user staring at a white page while one 1.2 MB file downloads.
     */
    rollupOptions: {
      output: {
        // Path-based rather than id-based: `firebase/*` is a transitive
        // dependency reached through @proofline/firebase-layer, so naming it as
        // an entry module fails to resolve from the app root.
        manualChunks(id) {
          /*
           * Analytics gets its own chunk, and it is the only one of these that
           * is loaded on demand.
           *
           * A blanket rule folding every `@firebase/*` package into one
           * `firebase` chunk looks tidy and destroys the point of the dynamic
           * import in `timing-sink.ts`: Rollup honours `manualChunks` over
           * dynamic-import splitting, so ~3.7 kB gzipped of Analytics ended up
           * in the chunk that loads before first paint — paid on every page
           * load to instrument a feature most sessions never reach.
           *
           * `@firebase/analytics` must be matched before the general Firebase
           * rule, since the general rule would otherwise claim it.
           */
          if (id.includes("node_modules") && /@firebase[/\\]analytics/.test(id)) {
            return "firebase-analytics";
          }
          if (id.includes("node_modules") && /@firebase|[/\\]firebase[/\\]/.test(id)) {
            return "firebase";
          }
          if (id.includes("node_modules") && /react|scheduler/.test(id)) {
            return "react";
          }
          return undefined;
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    // The preview environment proxies from a different origin; Vite's default
    // host check would 403 those requests.
    allowedHosts: true,
  },
  preview: {
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
