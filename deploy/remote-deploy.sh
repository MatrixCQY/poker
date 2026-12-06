#!/usr/bin/env bash
# Ship the committed code to a server over SSH and (re)start it with Docker Compose.
# The server never needs access to the (private) git repository.
#   usage: deploy/remote-deploy.sh user@host [remote_dir]
set -euo pipefail
target="${1:?usage: deploy/remote-deploy.sh user@host [remote_dir]}"
dir="${2:-poker}"
cd "$(git rev-parse --show-toplevel)"
if ! git diff --quiet HEAD --; then
  echo "note: uncommitted changes are NOT deployed (git archive ships HEAD = $(git rev-parse --short HEAD))" >&2
fi
echo "==> uploading $(git rev-parse --short HEAD) to $target:~/$dir"
git archive --format=tar HEAD | ssh "$target" "mkdir -p ~/$dir && tar -x -C ~/$dir"
ssh "$target" bash -s -- "$dir" <<'REMOTE'
set -euo pipefail
cd ~/"$1"/deploy
if [ ! -f .env ]; then
  echo "!! ~/$1/deploy/.env is missing: copy .env.example to .env, set DOMAIN and PUBLIC_ORIGIN, then rerun." >&2
  exit 1
fi
docker compose up -d --build
echo "==> waiting for the health check"
for i in $(seq 1 30); do
  if docker compose exec -T poker wget -qO- http://127.0.0.1:8080/healthz 2>/dev/null; then echo; echo "==> up"; exit 0; fi
  sleep 2
done
echo "!! health check did not pass; recent logs:" >&2
docker compose logs --tail=50 poker >&2
exit 1
REMOTE
