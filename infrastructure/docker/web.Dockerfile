# Builds the React app, then copies only the static files into the Nginx image.
FROM node:26-alpine AS build
RUN npm install --global pnpm@10.33.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @pulse/web...
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/web apps/web
# Uses the image's own Node 26, because `pnpm run` expects the copy it manages on a developer machine.
WORKDIR /app/apps/web
# "true" swaps the Lab for a labelled simulation. Only the cloud file sets it.
ARG PUBLIC_DEMO=false
RUN VITE_PUBLIC_DEMO=$PUBLIC_DEMO node node_modules/vite/bin/vite.js build

FROM nginx:1.30-alpine
COPY infrastructure/nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
