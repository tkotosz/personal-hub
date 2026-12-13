# Browser end-to-end check (make e2e). The image ships the browsers for this Playwright version.
FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /e2e
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY *.mjs ./
# Made-up test files (a Strava export with synthetic points), uploaded by the checks.
COPY fixtures ./fixtures
CMD ["node", "--test", "--test-concurrency=1"]
