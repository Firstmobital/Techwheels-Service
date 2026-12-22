# Techwheels AI OS execution server.
# Build from the REPOSITORY ROOT (the server shares src/lib/aiOs with the CRM UI):
#   docker build -f agent-server/Dockerfile -t techwheels-agent-server .
ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json ./package.json
COPY src/lib/aiOs ./src/lib/aiOs
COPY agent-server/package.json agent-server/package-lock.json ./agent-server/
RUN cd agent-server && npm ci --omit=dev && npm cache clean --force
COPY agent-server/src ./agent-server/src
WORKDIR /app/agent-server
USER node
ENV NODE_ENV=production
CMD ["node", "src/index.js"]
