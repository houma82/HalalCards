#!/bin/sh
# Builds the engines into web/leekha.wasm, web/tarneeb.wasm, web/400.wasm and web/trex.wasm. Needs clang and lld (wasm-ld).
set -e
cd "$(dirname "$0")/.."
CLANG=${CLANG:-clang}
$CLANG --target=wasm32 -O3 -std=c++17 -nostdlib -fno-exceptions -fno-rtti -mbulk-memory \
  -Wl,--no-entry -Wl,-z,stack-size=1048576 -fuse-ld=lld -o web/leekha.wasm src/leekha.cpp
echo "built web/leekha.wasm ($(wc -c < web/leekha.wasm) bytes)"
$CLANG --target=wasm32 -O3 -std=c++17 -nostdlib -fno-exceptions -fno-rtti -mbulk-memory \
  -Wl,--no-entry -Wl,-z,stack-size=1048576 -fuse-ld=lld -o web/tarneeb.wasm src/tarneeb.cpp
echo "built web/tarneeb.wasm ($(wc -c < web/tarneeb.wasm) bytes)"
$CLANG --target=wasm32 -O3 -std=c++17 -nostdlib -fno-exceptions -fno-rtti -mbulk-memory \
  -Wl,--no-entry -Wl,-z,stack-size=1048576 -fuse-ld=lld -o web/400.wasm src/400.cpp
echo "built web/400.wasm ($(wc -c < web/400.wasm) bytes)"
$CLANG --target=wasm32 -O3 -std=c++17 -nostdlib -fno-exceptions -fno-rtti -mbulk-memory \
  -Wl,--no-entry -Wl,-z,stack-size=1048576 -fuse-ld=lld -o web/trex.wasm src/trex.cpp
echo "built web/trex.wasm ($(wc -c < web/trex.wasm) bytes)"
