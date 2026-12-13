#!/usr/bin/env bash
# Runs on the prod VM over SSH (see the deploy workflow). Loads the image the
# workflow uploaded, runs migrations for the API, restarts one service and
# rolls back to the previous image if the health check fails.
# Usage: remote.sh <api|crm> <commit-sha> <health-url>
set -euo pipefail

SERVICE="$1"
TAG="$2"
CHECK_URL="$3"
IMAGE="deploy-$SERVICE"
ARCHIVE="/tmp/$IMAGE-$TAG.tar.gz"

cd ~/taptamak/deploy

echo "Loading $IMAGE:$TAG"
gunzip -c "$ARCHIVE" | docker load -q
rm -f "$ARCHIVE"

docker tag "$IMAGE:latest" "$IMAGE:prev"
docker tag "$IMAGE:$TAG" "$IMAGE:latest"

rollback() {
  echo "Rolling back $SERVICE to the previous image"
  docker tag "$IMAGE:prev" "$IMAGE:latest"
  docker compose up -d --no-build --force-recreate "$SERVICE"
  exit 1
}

if [ "$SERVICE" = api ]; then
  echo "Applying database migrations"
  # The old container keeps serving while migrations run. They are not undone on rollback.
  docker compose run --rm --no-deps -T api npx prisma migrate deploy </dev/null || rollback
fi

docker compose up -d --no-build --force-recreate "$SERVICE"

echo "Waiting for $CHECK_URL"
for _ in $(seq 1 30); do
  sleep 4
  if [ "$(curl -s -o /dev/null -w '%{http_code}' "$CHECK_URL")" = 200 ]; then
    echo "$SERVICE is up on $TAG"
    # Keep latest, prev and dated manual tags; drop older commit-tagged images.
    docker images "$IMAGE" --format '{{.Tag}}' | grep -E '^[0-9a-f]{40}$' | grep -v "^$TAG$" \
      | xargs -r -I{} docker rmi "$IMAGE:{}" >/dev/null || true
    exit 0
  fi
done

echo "$SERVICE did not answer 200 in 2 minutes"
docker compose logs --tail 40 "$SERVICE" || true
rollback
