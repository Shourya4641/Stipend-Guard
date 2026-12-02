# One image for every role (guard, seller, agent); docker-compose.yml picks the command.
# No secrets are ever copied in: .dockerignore excludes .env and key files, and the
# agent's key is mounted at runtime as a compose secret (guard service only).
FROM node:24-slim

WORKDIR /app

# Dependencies first, so code changes don't reinstall them.
# Dev dependencies are needed: the roles run through tsx.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json drizzle.config.ts ./
COPY drizzle ./drizzle
COPY src ./src

# The agent keeps its last receipt here (a named volume in compose).
RUN mkdir -p /state && chown node:node /state

ENV NODE_ENV=production
USER node