# One-off container: `compose` and `verify` (Node runs the TypeScript directly).
FROM node:26.15.0-alpine
WORKDIR /tools
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
ENTRYPOINT ["node", "/tools/src/cli.ts"]
