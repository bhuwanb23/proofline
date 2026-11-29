#!/usr/bin/env bash
# Executes the C ABI the way a foreign caller does.
#
#   ./c-harness/run.sh
#
# Builds the host shared library, compiles the harness against the GENERATED
# header, and runs it. This is the only test in the repository where the
# consumer of the parser is not Rust — which is what makes it evidence for the
# Android and iOS claim rather than a restatement of it.
set -euo pipefail
cd "$(dirname "$0")/.."

cargo build --release --lib
cc -O1 -Wall -Wextra -std=c11 -Iinclude c-harness/main.c \
  -L target/release -lproofline_evidence_parser -o target/c-harness
LD_LIBRARY_PATH=target/release ./target/c-harness
