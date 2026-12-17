# API Jar'Monie Caisse — image de production.
# Construction depuis la racine du dépôt :  docker build -f apps/api/Dockerfile -t jarmonie-api .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/desktop/package.json ./apps/desktop/package.json
RUN npm ci --workspace @jarmonie/api --include-workspace-root \
 && npm run build --workspace @jarmonie/api

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/desktop/package.json ./apps/desktop/package.json
RUN npm ci --workspace @jarmonie/api --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY apps/api/migrations ./apps/api/migrations
WORKDIR /app/apps/api
USER node
EXPOSE 8080
# Applique les migrations en attente (verrou consultatif : sûr avec plusieurs instances), puis démarre.
CMD ["sh", "-c", "node dist/scripts/migrate.mjs && node dist/src/server.mjs"]
