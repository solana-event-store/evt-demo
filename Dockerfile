# syntax=docker/dockerfile:1
#
# Démo tic-tac-toe, servie sous /demo (basePath). Images Next.js `standalone`.
# Les variables NEXT_PUBLIC_* sont lues au build : elles passent en ARG.

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.9.0 --activate
WORKDIR /app

FROM base AS deps
COPY app/package.json app/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
ARG NEXT_PUBLIC_EVT_STORE_API_URL=https://evt-store.net/api
ARG NEXT_PUBLIC_EVT_STORE_API_KEY=
ARG NEXT_PUBLIC_SOLANA_CLUSTER=devnet
ARG NEXT_PUBLIC_SOLANA_RPC_URL=https://api.devnet.solana.com
ARG NEXT_PUBLIC_DEMO_PROGRAM_ID=
ARG NEXT_PUBLIC_EVT_STORE_PROGRAM_ID=Htor6YTegN8f8R6hzKmCc8mGzrWuEEMSGnzff574uypY
ENV NEXT_PUBLIC_EVT_STORE_API_URL=$NEXT_PUBLIC_EVT_STORE_API_URL \
    NEXT_PUBLIC_EVT_STORE_API_KEY=$NEXT_PUBLIC_EVT_STORE_API_KEY \
    NEXT_PUBLIC_SOLANA_CLUSTER=$NEXT_PUBLIC_SOLANA_CLUSTER \
    NEXT_PUBLIC_SOLANA_RPC_URL=$NEXT_PUBLIC_SOLANA_RPC_URL \
    NEXT_PUBLIC_DEMO_PROGRAM_ID=$NEXT_PUBLIC_DEMO_PROGRAM_ID \
    NEXT_PUBLIC_EVT_STORE_PROGRAM_ID=$NEXT_PUBLIC_EVT_STORE_PROGRAM_ID \
    NEXT_TELEMETRY_DISABLED=1
COPY app ./
RUN pnpm build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
EXPOSE 3000
CMD ["node", "server.js"]
