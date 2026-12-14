# A tiny subgraph used only by the end-to-end check (make e2e).
FROM node:26.15.0-alpine
WORKDIR /fixture
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.mjs connections.yaml ./
COPY mcp-tools ./mcp-tools
USER node
CMD ["node", "server.mjs"]
