/*
 * The C ABI exercised the way a foreign caller will use it.
 *
 * This is deliberately C and not Rust: the Rust tests in tests/ffi_bindings.rs
 * construct CString values from Rust, which means a bug in how a *caller*
 * allocates or frees would never appear. This harness links against the real
 * shared object through the generated header, which is the same relationship
 * Kotlin (via JNI) and Swift (via the module map) have to it.
 */
#include <stdio.h>
#include <string.h>
#include "proofline.h"

int main(void) {
    const char *diff =
        "diff --git a/src/a.ts b/src/a.ts\n"
        "--- a/src/a.ts\n"
        "+++ b/src/a.ts\n"
        "@@ -1,2 +1,3 @@\n"
        " const x = 1;\n"
        "+const y = 2;\n";

    const char *tests =
        "Tests: 3 passed, 1 failed, 4 total\n"
        "  x should fail\n";

    char *out = proofline_parse_evidence(diff, tests);
    if (out == NULL) { fprintf(stderr, "FAIL: null result\n"); return 1; }

    printf("result: %s\n", out);

    int ok = 1;
    if (strstr(out, "\"filePaths\"") == NULL)      { fprintf(stderr, "FAIL: filePaths missing\n"); ok = 0; }
    if (strstr(out, "\"failed\":1") == NULL)       { fprintf(stderr, "FAIL: failed count wrong\n"); ok = 0; }
    if (strstr(out, "\"passed\":3") == NULL)       { fprintf(stderr, "FAIL: passed count wrong\n"); ok = 0; }

    proofline_free(out);

    char *v = proofline_version();
    printf("version: %s\n", v);
    if (strcmp(v, "1.2.0") != 0) { fprintf(stderr, "FAIL: version\n"); ok = 0; }
    proofline_free(v);

    /* Null handling, exactly as Kotlin's String? reaches the boundary. */
    char *empty = proofline_parse_evidence(NULL, NULL);
    if (empty == NULL) { fprintf(stderr, "FAIL: null input crashed\n"); ok = 0; }
    else { printf("null-input result ok (%zu bytes)\n", strlen(empty)); proofline_free(empty); }

    printf(ok ? "ALL C ABI CHECKS PASSED\n" : "C ABI CHECKS FAILED\n");
    return ok ? 0 : 1;
}
