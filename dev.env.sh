# Run "source dev.env.sh" in Git Bash before cargo or bun. Every cache and build file stays in this folder.
root="$(cygpath -m "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)")"
export CARGO_HOME="$root/.cache/cargo" CARGO_TARGET_DIR="$root/target" CARGO_BUILD_JOBS=5 BUN_INSTALL_CACHE_DIR="$root/.cache/bun"
export TEMP="$root/.cache/tmp" TMP="$root/.cache/tmp" PATH="$(cygpath -u "$USERPROFILE")/.cargo/bin:$(cygpath -u "$USERPROFILE")/.bun/bin:$PATH"
mkdir -p "$TEMP"
# Nothing about this PC (folders, user name) may end up in the program.
back="$(cygpath -w "$root")"
export CARGO_ENCODED_RUSTFLAGS="$(printf '%s\x1f' "--remap-path-prefix=$back=app" "--remap-path-prefix=$root=app" "--remap-path-prefix=$back\\.cache\\cargo=cargo")--remap-path-prefix=$root/.cache/cargo=cargo"
# The same for C code, whose messages carry file names. A dash, because Git Bash rewrites values that start with a slash.
export CL="-d1trimfile:$back\\.cache\\cargo\\"
unset root back
