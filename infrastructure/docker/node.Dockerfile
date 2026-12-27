# One image for every Node service. Compose chooses which file to run.
# Node 26 runs TypeScript directly by removing the types, so there is no build step.
FROM node:26-alpine
RUN npm install --global pnpm@10.33.1
WORKDIR /app
# Manifests first, so a source change does not reinstall dependencies.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/platform/package.json packages/platform/
COPY packages/database/package.json packages/database/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/simulator/package.json apps/simulator/
COPY apps/lab/package.json apps/lab/
COPY apps/agent/package.json apps/agent/
RUN pnpm install --frozen-lockfile --prod --filter '!@pulse/web' --filter '!@pulse/tests' --filter '!@pulse/agent'
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
COPY apps/simulator apps/simulator
COPY apps/lab apps/lab
USER node
