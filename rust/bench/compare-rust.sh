#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
base=$(mktemp -d)
trap 'rm -rf "$base"' EXIT
mkdir "$base/src"
cp bench/previous/*.rs "$base/src"
cp bench/previous/Cargo.* "$base/"
mkdir "$base/examples"; cp examples/{compare,burst}.rs "$base/examples/"
cp default.json "$base/"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
cargo build --locked --release --examples --manifest-path "$base/Cargo.toml"
cp "$CARGO_TARGET_DIR/release/examples/"{compare,burst} "$base/"
cargo build --locked --release --examples
python3 bench/rust-pair.py "$base" "$CARGO_TARGET_DIR/release/examples"
