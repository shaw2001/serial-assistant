#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
base=$(mktemp -d)
trap 'rm -rf "$base"' EXIT
cp -r bench/base "$base/native"
cp bench/compare_test.go "$base/native/internal/core/"
(cd "$base/native"; go test -buildvcs=false -c ./internal/core -o "$base/gobench")
export GO_BENCH="$base/gobench"
cargo build --locked --release --examples
python3 bench/run.py
for size in 1 8; do SIZE=$size timeout 90 python3 bench/pty_run.py; done
