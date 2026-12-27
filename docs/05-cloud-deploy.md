# Cloud deployment

**Status:** prepared and checked locally, not yet deployed. It needs a server and a domain name.

## What changes

- The Lab and the Docker proxy do not run. They could control the server.
- Caddy adds HTTPS, and cookies are marked Secure.
- Only ports 80 and 443 are public. Postgres and Redis are not published.
- Every secret is random.

One server is enough for a demonstration, but it is a single point of failure. Production would use managed Postgres and Redis, a cloud load balancer, and containers across several zones.

## Steps

You need a Linux server with 4 CPUs, 8 GB of memory, Docker with Compose, and ports 80 and 443 open. The history queries and three replicas make a smaller server slow.

1. Point a DNS A record for your domain at the server's IP address.
2. Copy the project to the server, then connect to it.
3. Run these commands in the project folder. Replace `pulse.example.com` with your domain:

```bash
scripts/make-cloud-env.sh pulse.example.com
docker compose -f docker-compose.yml -f docker-compose.cloud.yml up --build -d --wait
```

4. Check that it answers:

```bash
curl -I https://pulse.example.com
```

To remove everything, including the data:

```bash
docker compose -f docker-compose.yml -f docker-compose.cloud.yml down -v
```
