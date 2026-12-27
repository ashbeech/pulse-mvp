#!/bin/sh
# Writes a .env with strong random secrets for a server. Usage: scripts/make-cloud-env.sh pulse.example.com
set -eu
cd "$(dirname "$0")/.."
domain="${1:?Give the domain name, for example: scripts/make-cloud-env.sh pulse.example.com}"
[ ! -e .env ] || { echo ".env already exists. Move it away first, because it may hold the only copy of its secrets." >&2; exit 1; }
secret() { openssl rand -hex 32; }
umask 077
cat > .env <<ENV
PULSE_DOMAIN=$domain
POSTGRES_PASSWORD=$(secret)
SESSION_SECRET=$(secret)
INTERNAL_TOKEN=$(secret)
DEMO_PASSWORD=$(openssl rand -hex 8)
ACME_AGENT_TOKEN=$(secret)
GLOBEX_AGENT_TOKEN=$(secret)
ACME_ENROLMENT_TOKEN=$(secret)
ENV
echo "Wrote .env. The demo password is on the DEMO_PASSWORD line."
