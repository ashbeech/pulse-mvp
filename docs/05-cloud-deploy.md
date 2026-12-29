# Cloud deployment

**Status:** deployed on 27 December 2026 to one Google Cloud `e2-standard-2` server (2 CPUs, 8 GB) running Ubuntu 24.04. The browser tests passed against it, and it came back by itself within a minute of a reboot.

## What changes

- The Lab and the Docker proxy do not run. They could control the server.
- The Lab page shows a simulation instead, labelled "Demo simulated data". It runs in the visitor's browser and sends nothing to the server, so visitors cannot affect each other. See [`simulation.ts`](../apps/web/src/features/lab/simulation.ts).
- Caddy adds HTTPS, and cookies are marked Secure.
- Only ports 80 and 443 are public. Postgres and Redis are not published.
- Every secret is random.

One server is enough for a demonstration, but it is a single point of failure. Production would use managed Postgres and Redis, a cloud load balancer, and containers across several zones.

## Steps

You need a Linux server with 2 CPUs, 4 GB of memory, Docker with Compose, and ports 80 and 443 open. In normal running the 8 GB server had 1.3 GB in use and less than one CPU busy. It has not been load tested.

One open dashboard with 700 machines receives about 0.44 GB an hour, so check what the host charges for outbound data.

1. Point a DNS A record for your domain at the server's IP address. For a short demo, a name such as `pulse.203-0-113-7.sslip.io` needs no DNS setup. Put your server's IP address in it.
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
