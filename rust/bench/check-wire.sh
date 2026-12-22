#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cargo run --locked --example wire -- "$tmp"
node bench/check-wire.mjs "$tmp"
