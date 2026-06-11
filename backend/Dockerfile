FROM node:20-slim AS base
RUN corepack enable && apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Instalar deps del workspace backend
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY backend/package.json ./backend/
RUN pnpm install --filter backend --frozen-lockfile

# Copiar el código y generar Prisma client + build
COPY backend ./backend
RUN pnpm --filter backend prisma:generate && pnpm --filter backend build

WORKDIR /app/backend
CMD ["node", "dist/index.js"]
