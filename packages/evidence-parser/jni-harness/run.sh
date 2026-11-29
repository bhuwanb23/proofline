#!/usr/bin/env bash
# Exercises the JNI bridge from a real JVM (4.5.2).
#
# Not an Android test — it runs the HOST build of src/jni.rs, which is the same
# source the .so ships. What it proves: the exported symbol names match the
# class and method names, the jstring marshalling is correct, and a null
# argument does not crash the bridge.
set -euo pipefail
cd "$(dirname "$0")/.."

cargo build --release --features jni-bridge
javac -encoding UTF-8 -d jni-harness/out jni-harness/ai/proofline/parser/Parser.java
java -Djava.library.path=target/release -cp jni-harness/out ai.proofline.parser.Parser
