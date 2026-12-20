# Full-stack production container for FROSTLOCK (Control Plane + Cedar WASM + Python 3.12 Strands Twin + Proxy + UI + Landing Video)
FROM public.ecr.aws/docker/library/node:24-slim AS builder
WORKDIR /app

COPY package.json ./
COPY policies ./policies
COPY saga ./saga
COPY agent ./agent
COPY cli ./cli
COPY mcp-server ./mcp-server
COPY control-plane/package*.json ./control-plane/
COPY web/package*.json ./web/

RUN npm --prefix control-plane ci || npm --prefix control-plane install
RUN npm --prefix web ci || npm --prefix web install

COPY control-plane ./control-plane
COPY web ./web
COPY docs/assets ./docs/assets

RUN npm --prefix control-plane run build
RUN npm --prefix web run build

FROM public.ecr.aws/docker/library/node:24-slim
WORKDIR /app

# Install Python 3 for the real Strands dependency & CloudTrail blast-radius twin
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4310
ENV PROXY_PORT=4311
ENV FROSTLOCK_PYTHON=python3

COPY --from=builder /app/package.json ./
COPY --from=builder /app/policies ./policies
COPY --from=builder /app/saga ./saga
COPY --from=builder /app/agent ./agent
COPY --from=builder /app/cli ./cli
COPY --from=builder /app/mcp-server ./mcp-server
COPY --from=builder /app/docs/assets ./docs/assets
COPY --from=builder /app/control-plane/package*.json ./control-plane/
COPY --from=builder /app/control-plane/node_modules ./control-plane/node_modules
COPY --from=builder /app/control-plane/dist ./control-plane/dist
COPY --from=builder /app/web/dist ./web/dist

EXPOSE 4310
CMD ["node", "control-plane/dist/src/server.js"]
