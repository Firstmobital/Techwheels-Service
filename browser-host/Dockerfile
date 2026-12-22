# Techwheels AI OS browser host: Playwright + headless Chromium (amd64/arm64).
# Build from the REPOSITORY ROOT:
#   docker build -f browser-host/Dockerfile -t techwheels-browser-host .
# Profiles live under /data/profiles (one directory per AI employee): mount a volume.
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE}
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY browser-host/package.json browser-host/package-lock.json ./
RUN npm ci --omit=dev \
 && npx playwright install --with-deps --only-shell chromium \
 && npm cache clean --force && rm -rf /var/lib/apt/lists/* /root/.npm
COPY browser-host/src ./src
RUN mkdir -p /data/profiles && chown -R node:node /data
USER node
ENV NODE_ENV=production HOME=/tmp BROWSER_DATA=/data/profiles PORT=7400
VOLUME ["/data"]
EXPOSE 7400
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:7400/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
