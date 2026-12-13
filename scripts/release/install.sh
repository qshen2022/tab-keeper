#!/bin/sh
# Installs the tab-keeper helper for this user only: https://github.com/qshen2022/tab-keeper
# It downloads Node.js from nodejs.org and the helper from GitHub, checks both, and puts them in
# ~/Library/Application Support/tab-keeper. Nothing else on this Mac changes, except one file that tells Chrome where the helper is.
# To sign out and remove everything, run it with --remove.
set -eu

fail() { echo "tab-keeper: $1" >&2; exit 1; }

# get <address> <file> <sha256>
get() {
  curl -fsSL --retry 3 -o "$2" "$1" || fail "could not download $1"
  echo "$3  $2" | shasum -a 256 -c - >/dev/null 2>&1 || fail "$1 is not the file we expected. Nothing was installed."
}

main() {
  [ "$(uname -s)" = Darwin ] || fail 'this installer is for macOS.'
  dir="${TAB_KEEPER_DIR:-$HOME/Library/Application Support/tab-keeper}"
  temp=$(mktemp -d)
  trap 'rm -rf "$temp"' EXIT

  case "$(uname -m)" in
    arm64) node=node-v@NODE@-darwin-arm64 sum=@DARWIN_ARM64@ ;;
    x86_64) node=node-v@NODE@-darwin-x64 sum=@DARWIN_X64@ ;;
    *) fail "this Mac's processor is not supported." ;;
  esac
  get '@BASE@/setup.mjs' "$temp/setup.mjs" @SETUP@
  get '@BASE@/helper.mjs' "$temp/helper.mjs" @HELPER@

  if [ "${1:-}" = --remove ] && [ ! -e "$dir" ]; then echo 'tab-keeper: the helper is not installed.'; return; fi
  if [ "${1:-}" = --remove ] && [ -x "$dir/node" ]; then
    cp "$dir/node" "$temp/node"
  else
    echo 'Downloading Node.js (30 MB)...'
    get "https://nodejs.org/dist/v@NODE@/$node.tar.xz" "$temp/node.tar.xz" "$sum"
    tar -xJf "$temp/node.tar.xz" -C "$temp" --strip-components 2 "$node/bin/node"
  fi

  if [ "${1:-}" = --remove ]; then
    "$temp/node" "$temp/setup.mjs" --remove "--app-dir=$dir" ${TAB_KEEPER_CHROME:+"--chrome-dir=$TAB_KEEPER_CHROME"}
  else
    (umask 077 && mkdir -p "$dir")
    mv -f "$temp/node" "$dir/node"
    "$dir/node" "$temp/setup.mjs" "--app-dir=$dir" ${TAB_KEEPER_CHROME:+"--chrome-dir=$TAB_KEEPER_CHROME"}
  fi
}

main "$@"   # on the last line, so a download that stops halfway runs nothing
