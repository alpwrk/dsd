#!/bin/sh
# Tests for ../install.sh - fully offline: curl/wget/package managers are
# mocked, installs go into temp dirs, and the "binary" is a tiny fixture
# script. Run:  sh tests/install_test.sh
set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
INSTALLER="$ROOT/install.sh"
TMP=$(mktemp -d 2>/dev/null || echo "/tmp/dsd-install-test.$$")
mkdir -p "$TMP"
trap 'rm -rf "$TMP"' EXIT INT TERM

# Isolate CA check during offline tests (host may or may not have standard cert paths).
export DSD_SKIP_CA_CHECK=1

PASS=0; FAIL=0; FAILED=""
check() {  # $1 = description, rest = command (exit 0 = pass)
    _desc=$1; shift
    if "$@" >"$TMP/last.log" 2>&1; then
        PASS=$((PASS + 1)); printf 'ok   %s\n' "$_desc"
    else
        FAIL=$((FAIL + 1)); FAILED="$FAILED | $_desc"
        printf 'FAIL %s\n' "$_desc"
    fi
}
check_not() {  # inverse of check
    _desc=$1; shift
    if "$@" >"$TMP/last.log" 2>&1; then
        FAIL=$((FAIL + 1)); FAILED="$FAILED | $_desc"
        printf 'FAIL %s\n' "$_desc"
    else
        PASS=$((PASS + 1)); printf 'ok   %s\n' "$_desc"
    fi
}
has() { grep -qF "$1" "$2"; }  # has <literal-needle> <file>

# ------------------------------------------------------------- fixtures
FIX="$TMP/fixture"; mkdir -p "$FIX/stage"
cat > "$FIX/stage/dsd" <<'EOF'
#!/bin/sh
if [ "${1:-}" = "--version" ]; then echo "dsd 9.9.9"; exit 0; fi
echo "fake dsd"
EOF
chmod +x "$FIX/stage/dsd"
for _arch in x86_64 aarch64 armv7; do
    tar -czf "$FIX/dsd-v9.9.9-linux-$_arch.tar.gz" -C "$FIX/stage" dsd
    (cd "$FIX" && sha256sum "dsd-v9.9.9-linux-$_arch.tar.gz" > "dsd-v9.9.9-linux-$_arch.tar.gz.sha256")
done

# Pretty-printed release JSON matching real GitHub API shape (nested uploader object
# between name and browser_download_url, plus .sha256 assets before tarballs).
cat > "$FIX/release.json" <<EOF
{
  "tag_name": "v9.9.9",
  "assets": [
    {"url": "https://api.example.invalid/assets/101", "name": "dsd-v9.9.9-linux-x86_64.tar.gz.sha256", "uploader": {"login": "github-actions[bot]", "id": 41898282}, "browser_download_url": "https://example.invalid/releases/download/v9.9.9/dsd-v9.9.9-linux-x86_64.tar.gz.sha256"},
    {"url": "https://api.example.invalid/assets/102", "name": "dsd-v9.9.9-linux-x86_64.tar.gz", "uploader": {"login": "github-actions[bot]", "id": 41898282}, "browser_download_url": "https://example.invalid/releases/download/v9.9.9/dsd-v9.9.9-linux-x86_64.tar.gz"},
    {"url": "https://api.example.invalid/assets/201", "name": "dsd-v9.9.9-linux-aarch64.tar.gz.sha256", "uploader": {"login": "github-actions[bot]", "id": 41898282}, "browser_download_url": "https://example.invalid/releases/download/v9.9.9/dsd-v9.9.9-linux-aarch64.tar.gz.sha256"},
    {"url": "https://api.example.invalid/assets/202", "name": "dsd-v9.9.9-linux-aarch64.tar.gz", "uploader": {"login": "github-actions[bot]", "id": 41898282}, "browser_download_url": "https://example.invalid/releases/download/v9.9.9/dsd-v9.9.9-linux-aarch64.tar.gz"},
    {"url": "https://api.example.invalid/assets/301", "name": "dsd-v9.9.9-linux-armv7.tar.gz.sha256", "uploader": {"login": "github-actions[bot]", "id": 41898282}, "browser_download_url": "https://example.invalid/releases/download/v9.9.9/dsd-v9.9.9-linux-armv7.tar.gz.sha256"},
    {"url": "https://api.example.invalid/assets/302", "name": "dsd-v9.9.9-linux-armv7.tar.gz", "uploader": {"login": "github-actions[bot]", "id": 41898282}, "browser_download_url": "https://example.invalid/releases/download/v9.9.9/dsd-v9.9.9-linux-armv7.tar.gz"}
  ]
}
EOF

# Minified single-line release JSON (tests non-greedy object parsing!)
tr -d '\n' < "$FIX/release.json" > "$FIX/release-min.json"

# Bad-checksum fixture: same tarballs, zeroed hashes.
FIXBAD="$TMP/fixture-bad"; mkdir -p "$FIXBAD"
for _arch in x86_64 aarch64 armv7; do
    cp "$FIX/dsd-v9.9.9-linux-$_arch.tar.gz" "$FIXBAD/"
    printf '0000000000000000000000000000000000000000000000000000000000000000  dsd-v9.9.9-linux-%s.tar.gz\n' "$_arch" \
        > "$FIXBAD/dsd-v9.9.9-linux-$_arch.tar.gz.sha256"
done

# Crashing binary fixture (prints stderr message and exits non-zero: simulates SIGILL).
FIXCRASH="$TMP/fixture-crash"; mkdir -p "$FIXCRASH/stage"
cat > "$FIXCRASH/stage/dsd" <<'EOF'
#!/bin/sh
echo "Illegal instruction" >&2
exit 132
EOF
chmod +x "$FIXCRASH/stage/dsd"
for _arch in x86_64 aarch64 armv7; do
    tar -czf "$FIXCRASH/dsd-v9.9.9-linux-$_arch.tar.gz" -C "$FIXCRASH/stage" dsd
    (cd "$FIXCRASH" && sha256sum "dsd-v9.9.9-linux-$_arch.tar.gz" > "dsd-v9.9.9-linux-$_arch.tar.gz.sha256")
done

# Mock curl/wget: serve fixtures by URL basename or API asset ID; log every URL + headers.
MOCKBIN="$TMP/mockbin"; mkdir -p "$MOCKBIN"
cat > "$MOCKBIN/curl" <<'EOF'
#!/bin/sh
out=""; url=""; prev=""; hdrs=""
for a in "$@"; do
    [ "$prev" = "-o" ] && out=$a
    [ "$prev" = "-H" ] && hdrs="$hdrs | $a"
    case $a in http*) url=$a ;; esac
    prev=$a
done
printf '%s%s\n' "$url" "$hdrs" >> "$MOCK_LOG"
case $url in
    *api.github.com*)
        if [ "${MOCK_MINIFIED:-0}" = "1" ]; then cat "$FIX_DIR/release-min.json"; else cat "$FIX_DIR/release.json"; fi
        exit 0
        ;;
    */assets/101) src="$FIX_DIR/dsd-v9.9.9-linux-x86_64.tar.gz.sha256" ;;
    */assets/102) src="$FIX_DIR/dsd-v9.9.9-linux-x86_64.tar.gz" ;;
    */assets/201) src="$FIX_DIR/dsd-v9.9.9-linux-aarch64.tar.gz.sha256" ;;
    */assets/202) src="$FIX_DIR/dsd-v9.9.9-linux-aarch64.tar.gz" ;;
    */assets/301) src="$FIX_DIR/dsd-v9.9.9-linux-armv7.tar.gz.sha256" ;;
    */assets/302) src="$FIX_DIR/dsd-v9.9.9-linux-armv7.tar.gz" ;;
    *) src="$FIX_DIR/$(basename "$url")" ;;
esac
[ -f "$src" ] || { echo "mock curl: no fixture for $url" >&2; exit 22; }
if [ -n "$out" ]; then cat "$src" > "$out"; else cat "$src"; fi
EOF
cat > "$MOCKBIN/wget" <<'EOF'
#!/bin/sh
out=""; url=""; prev=""
for a in "$@"; do
    [ "$prev" = "-O" ] && out=$a
    case $a in http*) url=$a ;; esac
    prev=$a
done
printf '%s\n' "$url" >> "$MOCK_LOG"
case $url in *api.github.com*) cat "$FIX_DIR/release.json"; exit 0 ;; esac
src="$FIX_DIR/$(basename "$url")"
[ -f "$src" ] || { echo "mock wget: no fixture for $url" >&2; exit 22; }
if [ -n "$out" ] && [ "$out" != "-" ]; then cat "$src" > "$out"; else cat "$src"; fi
EOF
chmod +x "$MOCKBIN/curl" "$MOCKBIN/wget"

# Mock systemctl: logs every invocation; is-active succeeds only when
# MOCK_SYSTEMCTL_ACTIVE=1 (simulating an already-declared NixOS unit).
cat > "$MOCKBIN/systemctl" <<'EOF'
#!/bin/sh
printf 'systemctl %s\n' "$*" >> "${MOCK_LOG:-/dev/null}"
case "$*" in
    *is-active*) [ "${MOCK_SYSTEMCTL_ACTIVE:-0}" = "1" ] && exit 0 || exit 3 ;;
    *restart*) exit "${MOCK_SYSTEMCTL_RESTART_RC:-0}" ;;
    *) exit 0 ;;
esac
EOF
chmod +x "$MOCKBIN/systemctl"

# Fake NixOS os-release (installer reads $DSD_OS_RELEASE instead of /etc/os-release).
cat > "$FIX/os-release-nixos" <<'EOF'
NAME="NixOS"
ID=nixos
ID_LIKE=""
PRETTY_NAME="NixOS 24.11 (Vicuna)"
EOF

# Mock uname (unsupported-arch test).
UNAMEBIN="$TMP/unamebin"; mkdir -p "$UNAMEBIN"
printf '#!/bin/sh\necho sparc\n' > "$UNAMEBIN/uname"; chmod +x "$UNAMEBIN/uname"

# Fast restricted PATH farm: only symlinks tools actually used by install.sh.
TOOLS="sh id uname mktemp mkdir rm chmod cp mv install cat sed grep awk tr cut head wc find dirname basename tar gzip sha256sum shasum curl wget ls printf env"
make_rbin() {  # $1 = dir, $2.. = excluded command names
    _dir=$1; shift; mkdir -p "$_dir"
    for _t in $TOOLS; do
        _skip=0
        for _x in "$@"; do [ "$_t" = "$_x" ] && _skip=1; done
        [ "$_skip" = 1 ] && continue
        _p=$(command -v "$_t" 2>/dev/null) || continue
        case $_p in /*) ln -sf "$_p" "$_dir/$_t" ;; esac
    done
}

# Host arch in installer terms (for assertions).
case $(uname -m) in
    x86_64|amd64) HOST_ARCH=x86_64 ;;
    aarch64|arm64) HOST_ARCH=aarch64 ;;
    *) HOST_ARCH=x86_64 ;;
esac

printf 'Running install.sh tests (offline, mocked network)...\n\n'

# T1: syntax
check "sh -n install.sh" sh -n "$INSTALLER"

# T2: ASCII only (no bytes outside printable ASCII + whitespace)
_ascii_left=$(LC_ALL=C tr -d '[:print:][:space:]' < "$INSTALLER" | wc -c | tr -d ' ')
check "install.sh is ASCII-only" test "$_ascii_left" = 0
_ascii_left=$(LC_ALL=C tr -d '[:print:][:space:]' < "$ROOT/.github/workflows/release.yml" | wc -c | tr -d ' ')
check "release.yml is ASCII-only" test "$_ascii_left" = 0

# T3: shellcheck (when available)
if command -v shellcheck >/dev/null 2>&1; then
    check "shellcheck clean" shellcheck -s sh "$INSTALLER"
else
    printf 'skip shellcheck (not installed)\n'
fi

# T4: --help exits 0, documents --dry-run, and does NOT leak shell source code
sh "$INSTALLER" --help >"$TMP/t4.out" 2>&1; _rc=$?
check "--help exits 0 and documents --dry-run" sh -c "test $_rc -eq 0 && grep -qF -- '--dry-run' '$TMP/t4.out'"
check_not "--help does not leak 'set -u'" grep -qF 'set -u' "$TMP/t4.out"

# T5: invalid port rejected
sh "$INSTALLER" --dry-run --port 99999 --no-service --prefix "$TMP/p5p" >"$TMP/t5p.out" 2>&1; _rc=$?
check_not "out-of-range port exits non-zero" test "$_rc" = 0

# T6: dry-run changes nothing, prints the plan with the right asset name
sh "$INSTALLER" --dry-run --no-service --prefix "$TMP/p6" --state-dir "$TMP/s6" >"$TMP/t6.out" 2>&1; _rc=$?
check "dry-run exits 0" test "$_rc" = 0
check "dry-run prints [dry-run] commands" has "[dry-run]" "$TMP/t6.out"
check "dry-run names the host-arch asset" has "dsd-v0.0.0-dryrun-linux-$HOST_ARCH.tar.gz" "$TMP/t6.out"
check "dry-run creates no prefix dir" test ! -e "$TMP/p6"
check "dry-run creates no state dir" test ! -e "$TMP/s6"
check "dry-run shows a progress bar" has "[##" "$TMP/t6.out"

# T7: dry-run with service shows the systemd plan
sh "$INSTALLER" --dry-run --service --prefix "$TMP/p7" --state-dir "$TMP/s7" >"$TMP/t7.out" 2>&1; _rc=$?
check "dry-run --service exits 0" test "$_rc" = 0
check "dry-run --service shows unit + systemctl" sh -c "grep -qF 'dsd.service' '$TMP/t7.out' && grep -qF 'systemctl' '$TMP/t7.out'"

# T8: unsupported architecture is a clean error
PATH="$UNAMEBIN:$PATH" sh "$INSTALLER" --dry-run --prefix "$TMP/p8" >"$TMP/t8.out" 2>&1; _rc=$?
check_not "unsupported arch exits non-zero" test "$_rc" = 0
check "unsupported arch explains itself" has "unsupported architecture" "$TMP/t8.out"

# T9: full mocked install via curl (minified JSON, .sha256 listed BEFORE tarball!)
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t9.log" MOCK_MINIFIED=1 FIX_DIR="$FIX" \
    sh "$INSTALLER" --yes --no-service --prefix "$TMP/p9" --state-dir "$TMP/s9" >"$TMP/t9.out" 2>&1; _rc=$?
check "mocked curl install (minified JSON) exits 0" test "$_rc" = 0
check "binary installed and executable" test -x "$TMP/p9/dsd"
check "installed binary is the fixture" sh -c "'$TMP/p9/dsd' --version | grep -qF 'dsd 9.9.9'"
check "checksum verified" has "checksum OK" "$TMP/t9.out"
check "latest-release API was queried" has "api.github.com" "$TMP/t9.log"
check "exact tarball asset (not .sha256) was downloaded" has "releases/download/v9.9.9/dsd-v9.9.9-linux-$HOST_ARCH.tar.gz" "$TMP/t9.log"
check "state dir created" test -d "$TMP/s9/stacks"

# T10: private repo token uses API asset endpoint with Accept: application/octet-stream
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t10.log" FIX_DIR="$FIX" DSD_GITHUB_TOKEN="ghp_test_dummy" \
    sh "$INSTALLER" --yes --no-service --version 9.9.9 --prefix "$TMP/p10" --state-dir "$TMP/s10" >"$TMP/t10.out" 2>&1; _rc=$?
check "private-repo tokenized install exits 0" test "$_rc" = 0
check "private-repo uses releases/tags API" has "api.github.com/repos/piskevalee-cpu/dsd/releases/tags/v9.9.9" "$TMP/t10.log"
check "private-repo uses octet-stream asset URL" has "Accept: application/octet-stream" "$TMP/t10.log"

# T11: pinned --version (public) constructs download URL directly (no API call)
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t11.log" FIX_DIR="$FIX" \
    sh "$INSTALLER" --yes --no-service --version 9.9.9 --prefix "$TMP/p11" --state-dir "$TMP/s11" >"$TMP/t11.out" 2>&1; _rc=$?
check "pinned-version install exits 0" test "$_rc" = 0
check "pinned version normalized to v9.9.9 URL" has "/releases/download/v9.9.9/dsd-v9.9.9-linux-$HOST_ARCH.tar.gz" "$TMP/t11.log"
check_not "pinned public version does not call the API" grep -qF "api.github.com" "$TMP/t11.log"

# T12: checksum mismatch aborts and installs nothing
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t12.log" FIX_DIR="$FIXBAD" \
    sh "$INSTALLER" --yes --no-service --version 9.9.9 --prefix "$TMP/p12" --state-dir "$TMP/s12" >"$TMP/t12.out" 2>&1; _rc=$?
check_not "checksum mismatch exits non-zero" test "$_rc" = 0
check "checksum mismatch is reported" has "checksum mismatch" "$TMP/t12.out"
check_not "nothing installed on checksum mismatch" test -e "$TMP/p12/dsd"

# T13: crashing binary (SIGILL / exit 132) fails smoke test
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t13.log" FIX_DIR="$FIXCRASH" \
    sh "$INSTALLER" --yes --no-service --version 9.9.9 --prefix "$TMP/p13" --state-dir "$TMP/s13" >"$TMP/t13.out" 2>&1; _rc=$?
check_not "crashing binary fails smoke test" test "$_rc" = 0
check "smoke test reports failure" has "failed its smoke test" "$TMP/t13.out"

# T14: missing tar, user declines the install offer -> abort, no binary
RBIN14="$TMP/rbin14"; make_rbin "$RBIN14" tar
cat > "$RBIN14/apt-get" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$RBIN14/apt-get"
printf 'n\n' | env PATH="$RBIN14" DSD_ASK_STDIN=1 DSD_SUDO= /bin/sh "$INSTALLER" \
    --no-service --prefix "$TMP/p14" --state-dir "$TMP/s14" >"$TMP/t14.out" 2>&1; _rc=$?
check_not "declined dependency install exits non-zero" test "$_rc" = 0
check "missing dependency is reported" has "missing required dependencies" "$TMP/t14.out"
check_not "nothing installed when deps declined" test -e "$TMP/p14/dsd"

# T15: missing gzip detected
RBIN15="$TMP/rbin15"; make_rbin "$RBIN15" gzip
cat > "$RBIN15/apt-get" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$RBIN15/apt-get"
printf 'n\n' | env PATH="$RBIN15" DSD_ASK_STDIN=1 DSD_SUDO= /bin/sh "$INSTALLER" \
    --no-service --prefix "$TMP/p15" --state-dir "$TMP/s15" >"$TMP/t15.out" 2>&1; _rc=$?
check_not "missing gzip exits non-zero" test "$_rc" = 0
check "missing gzip is reported" has "gzip" "$TMP/t15.out"

# T16: missing tar, user accepts -> fake apt-get runs and provides tar
RBIN16="$TMP/rbin16"; make_rbin "$RBIN16" tar
rm -f "$RBIN16/curl"; cp "$MOCKBIN/curl" "$RBIN16/curl"; chmod +x "$RBIN16/curl"
cat > "$RBIN16/sudo" <<'EOF'
#!/bin/sh
exec "$@"
EOF
chmod +x "$RBIN16/sudo"
REAL_TAR=$(command -v tar)
REAL_LN=$(command -v ln)
cat > "$RBIN16/apt-get" <<EOF
#!/bin/sh
printf 'apt-get %s\n' "\$*" >> "$TMP/t16-pm.log"
for _a in "\$@"; do
    [ "\$_a" = "install" ] && "$REAL_LN" -sf "$REAL_TAR" "$RBIN16/tar"
done
exit 0
EOF
chmod +x "$RBIN16/apt-get"
printf 'y\n' | env PATH="$RBIN16" DSD_ASK_STDIN=1 DSD_SUDO="$RBIN16/sudo" MOCK_LOG="$TMP/t16.log" FIX_DIR="$FIX" \
    /bin/sh "$INSTALLER" --no-service --prefix "$TMP/p16" --state-dir "$TMP/s16" >"$TMP/t16.out" 2>&1; _rc=$?
check "accepted dependency install exits 0" test "$_rc" = 0
check "package manager was invoked to install tar" sh -c "grep -qF 'install' '$TMP/t16-pm.log' && grep -qF 'tar' '$TMP/t16-pm.log'"
check "binary installed after dependency install" test -x "$TMP/p16/dsd"

# T17: wget fallback when curl is absent (and warns about Tailscale needing curl)
RBIN17="$TMP/rbin17"; make_rbin "$RBIN17" curl
rm -f "$RBIN17/wget"; cp "$MOCKBIN/wget" "$RBIN17/wget"; chmod +x "$RBIN17/wget"
env PATH="$RBIN17" MOCK_LOG="$TMP/t17.log" FIX_DIR="$FIX" \
    /bin/sh "$INSTALLER" --yes --no-service --prefix "$TMP/p17" --state-dir "$TMP/s17" >"$TMP/t17.out" 2>&1; _rc=$?
check "wget-fallback install exits 0" test "$_rc" = 0
check "wget-fallback installed the binary" test -x "$TMP/p17/dsd"
check "wget-fallback warns about curl for Tailscale" has "Tailscale installer requires curl" "$TMP/t17.out"

# T18: uninstall dry-run prints removals, removes nothing
sh "$INSTALLER" --uninstall --dry-run --prefix "$TMP/p9" --state-dir "$TMP/s9" >"$TMP/t18.out" 2>&1; _rc=$?
check "uninstall --dry-run exits 0" test "$_rc" = 0
check "uninstall dry-run targets the binary" has "$TMP/p9/dsd" "$TMP/t18.out"
check "uninstall dry-run removed nothing" test -x "$TMP/p9/dsd"

# T19: Tailscale IP printed in summary (both plain and pixel mode)
env DSD_TAILSCALE_IP=100.64.12.34 DSD_PIXEL=1 \
    sh "$INSTALLER" --dry-run --no-service --port 8440 --prefix "$TMP/p19" --state-dir "$TMP/s19" >"$TMP/t19.out" 2>&1; _rc=$?
check "pixel mode dry-run exits 0" test "$_rc" = 0
check "pixel mode prints Tailscale URL" has "http://100.64.12.34:8440" "$TMP/t19.out"
check_not "pixel mode does not leak raw variable placeholders" grep -qF '${_' "$TMP/t19.out"

# T20: mocked tailscale binary IP detection works in plain mode
TSBIN="$TMP/tsbin"; mkdir -p "$TSBIN"
printf '#!/bin/sh\nif [ "$1" = "ip" ] && [ "$2" = "-4" ]; then echo 100.88.77.66; exit 0; fi\nexit 1\n' > "$TSBIN/tailscale"
chmod +x "$TSBIN/tailscale"
env PATH="$TSBIN:$PATH" \
    sh "$INSTALLER" --dry-run --no-service --port 9000 --prefix "$TMP/p20" --state-dir "$TMP/s20" >"$TMP/t20.out" 2>&1; _rc=$?
check "tailscale binary IP printed in summary" sh -c "test $_rc -eq 0 && grep -qF 'http://100.88.77.66:9000' '$TMP/t20.out'"

# T21: NixOS dry-run with --service prints a declarative snippet, writes no /etc unit
DSD_OS_RELEASE="$FIX/os-release-nixos" \
    sh "$INSTALLER" --dry-run --service --port 8555 --prefix "$TMP/p21" --state-dir "$TMP/s21" >"$TMP/t21.out" 2>&1; _rc=$?
check "nixos dry-run exits 0" test "$_rc" = 0
check "nixos dry-run prints declarative snippet" has "systemd.services.dsd" "$TMP/t21.out"
check "nixos dry-run snippet uses resolved prefix" has "$TMP/p21/dsd --host" "$TMP/t21.out"
check "nixos dry-run snippet uses requested port" has "port 8555" "$TMP/t21.out"
check "nixos dry-run points at nixos-rebuild" has "nixos-rebuild switch" "$TMP/t21.out"
check_not "nixos dry-run would not write /etc unit" has "would write /etc/systemd/system" "$TMP/t21.out"
check "nixos dry-run creates no snippet file" test ! -e "$TMP/s21/dsd-nixos.nix"

# T22: NixOS first install (unit not active): binary + snippet file, no enable, no /etc write
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t22.log" MOCK_SYSTEMCTL_ACTIVE=0 FIX_DIR="$FIX" \
    DSD_OS_RELEASE="$FIX/os-release-nixos" \
    sh "$INSTALLER" --yes --service --port 8555 --prefix "$TMP/p22" --state-dir "$TMP/s22" >"$TMP/t22.out" 2>&1; _rc=$?
check "nixos first install exits 0" test "$_rc" = 0
check "nixos first install installs the binary" test -x "$TMP/p22/dsd"
check "nixos first install writes the snippet file" test -s "$TMP/s22/dsd-nixos.nix"
check "nixos snippet declares systemd.services.dsd" has "systemd.services.dsd" "$TMP/s22/dsd-nixos.nix"
check "nixos snippet has the full ExecStart line" has "ExecStart = \"$TMP/p22/dsd --host 0.0.0.0 --port 8555" "$TMP/s22/dsd-nixos.nix"
check "nixos first install summary says ACTION REQUIRED" has "ACTION REQUIRED" "$TMP/t22.out"
check "nixos first install output points at nixos-rebuild" has "sudo nixos-rebuild switch" "$TMP/t22.out"
check_not "nixos first install never enables a unit" grep -q "systemctl enable" "$TMP/t22.log"
check_not "nixos first install never writes /etc/systemd" has "/etc/systemd/system/dsd.service" "$TMP/t22.out"

# T23: NixOS re-run with identical parameters, unit active: snippet unchanged, restart only
md5sum "$TMP/s22/dsd-nixos.nix" > "$TMP/t23.before"
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t23.log" MOCK_SYSTEMCTL_ACTIVE=1 FIX_DIR="$FIX" \
    DSD_OS_RELEASE="$FIX/os-release-nixos" \
    sh "$INSTALLER" --yes --service --port 8555 --prefix "$TMP/p22" --state-dir "$TMP/s22" >"$TMP/t23.out" 2>&1; _rc=$?
md5sum "$TMP/s22/dsd-nixos.nix" > "$TMP/t23.after"
check "nixos identical re-run exits 0" test "$_rc" = 0
check "nixos identical re-run leaves the snippet unchanged" cmp -s "$TMP/t23.before" "$TMP/t23.after"
check "nixos identical re-run restarts the service" has "systemctl restart dsd.service" "$TMP/t23.log"
check "nixos identical re-run reports the restart" has "restarted to pick up the new binary" "$TMP/t23.out"
check_not "nixos identical re-run needs no rebuild" has "ACTION REQUIRED" "$TMP/t23.out"

# T24: NixOS re-run with a changed port, unit active: snippet updated + rebuild notice + restart
env PATH="$MOCKBIN:$PATH" MOCK_LOG="$TMP/t24.log" MOCK_SYSTEMCTL_ACTIVE=1 FIX_DIR="$FIX" \
    DSD_OS_RELEASE="$FIX/os-release-nixos" \
    sh "$INSTALLER" --yes --service --port 8666 --prefix "$TMP/p22" --state-dir "$TMP/s22" >"$TMP/t24.out" 2>&1; _rc=$?
check "nixos changed-port re-run exits 0" test "$_rc" = 0
check "nixos changed-port snippet has the new port" has "port 8666" "$TMP/s22/dsd-nixos.nix"
check "nixos changed-port re-run warns the snippet changed" has "snippet changed" "$TMP/t24.out"
check "nixos changed-port re-run still restarts the service" has "systemctl restart dsd.service" "$TMP/t24.log"

# T25: NixOS uninstall dry-run: no /etc removal attempted, rebuild instructions printed
DSD_OS_RELEASE="$FIX/os-release-nixos" \
    sh "$INSTALLER" --uninstall --dry-run --prefix "$TMP/p22" --state-dir "$TMP/s22" >"$TMP/t25.out" 2>&1; _rc=$?
check "nixos uninstall dry-run exits 0" test "$_rc" = 0
check "nixos uninstall dry-run explains the declarative unit" has "NixOS detected" "$TMP/t25.out"
check "nixos uninstall dry-run points at nixos-rebuild" has "nixos-rebuild switch" "$TMP/t25.out"
check_not "nixos uninstall dry-run does not rm /etc unit" has "rm -f /etc/systemd/system/dsd.service" "$TMP/t25.out"
check "nixos uninstall dry-run removed nothing" test -x "$TMP/p22/dsd"

# T26: NixOS manual mode (--no-service) is untouched by the service branch
DSD_OS_RELEASE="$FIX/os-release-nixos" \
    sh "$INSTALLER" --dry-run --no-service --prefix "$TMP/p26" --state-dir "$TMP/s26" >"$TMP/t26.out" 2>&1; _rc=$?
check "nixos manual dry-run exits 0" test "$_rc" = 0
check "nixos manual dry-run prints the manual run command" has "manual run command would be" "$TMP/t26.out"
check_not "nixos manual dry-run prints no snippet" has "systemd.services.dsd" "$TMP/t26.out"

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
    printf 'failed checks:%s\n' "$FAILED"
    exit 1
fi
printf 'ALL TESTS PASSED\n'
