#!/usr/bin/env bash
# Builds the current commit and runs it on apps.my2cents.co.uk.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo 'Commit your changes first.' >&2; exit 1; }
TAG=$(git rev-parse --short HEAD)
docker build -t "quiz:$TAG" .
docker save "quiz:$TAG" | gzip | ssh apps 'gunzip | docker load'
ssh apps 'mkdir -p /opt/quiz'
scp deploy/apps/docker-compose.yml apps:/opt/quiz/
# Changes only TAG, so any secrets in .env are kept.
ssh apps "cd /opt/quiz && touch .env && chmod 600 .env && sed -i '/^TAG=/d' .env && echo TAG=$TAG >> .env && docker compose up -d --wait"
echo "Deployed quiz:$TAG to https://apps.my2cents.co.uk/quiz/"
