#!/usr/bin/env bash
set -euo pipefail
runtime="${DECIFOLD_CONTAINER_RUNTIME:-docker}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
image="decifold-isolated-tests:local"
"$runtime" image inspect "$image" >/dev/null
"$runtime" run --rm --network none --ipc none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 512m --memory-swap 512m \
  --cpus 1 --pids-limit 64 --ulimit cpu=60:60 --ulimit nofile=128:128 \
  --ulimit fsize=4194304:4194304 --ulimit core=0:0 --log-driver none \
  --tmpfs /dev/shm:ro,noexec,nosuid,nodev,size=1m \
  --tmpfs /scratch:rw,noexec,nosuid,nodev,size=64m,mode=1777 \
  --mount "type=bind,source=$repo,target=/app,readonly" \
  "$image" timeout --signal=KILL 90s /usr/bin/env -i \
  PATH=/usr/local/bin:/usr/bin:/bin HOME=/scratch/home TMPDIR=/scratch/tmp \
  XDG_CACHE_HOME=/scratch/cache LANG=C.UTF-8 TZ=UTC \
  /bin/sh -c 'mkdir -p /scratch/home /scratch/tmp /scratch/cache; cd /app; exec node --max-old-space-size=256 --experimental-strip-types --disable-warning=ExperimentalWarning --import ./test/register-ts.mjs --test test/*.test.mjs'
