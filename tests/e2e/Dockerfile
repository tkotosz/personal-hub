# Browser end-to-end check (make e2e). The image ships the browsers for one Playwright version: the one in
# package.json, which the Makefile passes on (Dependabot raises it there).
ARG PLAYWRIGHT_VERSION
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble
WORKDIR /e2e
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY *.mjs ./
# Made-up test files (a Strava export with synthetic points), uploaded by the checks.
COPY fixtures ./fixtures
CMD ["node", "--test", "--test-concurrency=1"]
