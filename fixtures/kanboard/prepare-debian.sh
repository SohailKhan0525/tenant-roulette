#!/usr/bin/env bash
# Opt-in fixture prerequisites; only writes in a temporary directory and node_modules.
set -euo pipefail
[ "$(uname -m)" = x86_64 ]
grep -qx 'VERSION_CODENAME=trixie' /etc/os-release
[ -f fixtures/kanboard/integration.test.mjs ] || { echo 'Run from the project root' >&2; exit 2; }
base=$(mktemp -d)
mkdir -p "$base/lists/partial" "$base/cache/archives/partial" "$base/debs" "$base/php"
cat > "$base/sources.list" <<'LIST'
deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian trixie main
deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian-security trixie-security main
LIST
opts=(-o "Dir::Etc::sourcelist=$base/sources.list" -o "Dir::Etc::sourceparts=-"
      -o "Dir::State::lists=$base/lists" -o "Dir::Cache=$base/cache"
      -o 'Acquire::Retries=0' -o 'Acquire::https::Timeout=15')
apt-get "${opts[@]}" update
(
  cd "$base/debs"
  apt-get "${opts[@]}" download php8.4-cli php8.4-common php8.4-sqlite3 php8.4-mbstring php8.4-xml php8.4-gd libonig5 libgd3 libargon2-1
  for pkg in *.deb; do dpkg-deb -x "$pkg" "$base/php"; done
)
git clone --depth 1 --branch v1.2.58 https://github.com/kanboard/kanboard.git "$base/app"
test "$(git -C "$base/app" rev-parse HEAD)" = 9879571e13a6fb141515505d5961b174fa51cd39
echo "df88a58a28ae686f60f737fcdc27c2a7895da9e89d93da710c595e4b95c4edac  $base/app/LICENSE" | sha256sum -c -
pdo=$(find "$base/php/usr/lib/php" -name pdo.so -print -quit)
[ -n "$pdo" ]
lib="$base/php/usr/lib/x86_64-linux-gnu"
php="$base/php/usr/bin/php8.4"
LD_LIBRARY_PATH="$lib" "$php" -n -v
mkdir -p node_modules/kanboard-fixture
python3 - "$base/app" "$php" "$(dirname "$pdo")" "$lib" <<'PY'
import json,sys
from pathlib import Path
Path('node_modules/kanboard-fixture/runtime.json').write_text(json.dumps(dict(zip(('upstream','php','ext','lib'),sys.argv[1:]))))
PY
printf 'Fixture prepared in %s\n' "$base"
