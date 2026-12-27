#!/bin/sh
# Runs a k6 script in Docker, on the same network as the stack. Usage: tests/load/run.sh steady
set -eu
cd "$(dirname "$0")/../.."
script="${1:-steady}"
password="$(sed -n 's/^DEMO_PASSWORD=//p' .env)"
# Scripts arrive as an archive on stdin, so this works wherever the project folder is.
tar -cf - -C tests/load lib.js "$script.js" | docker run --rm -i --network pulse-mvp_default --cpus 1 -e DEMO_PASSWORD="$password" \
  --entrypoint sh grafana/k6:latest -c "mkdir /tmp/k6 && tar -xf - -C /tmp/k6 && k6 run --quiet /tmp/k6/$script.js"
