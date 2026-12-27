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
RUN pnpm install --frozen-lockfile --prod
COPY packages packages
USER node
