# MIND MCP server (stdio) - https://m-i-n-d.ai
#
#   docker build -t mind-mcp .
#   docker run -i --rm -e MIND_API_KEY=mind_xxx mind-mcp
#
# MIND_API_KEY is required (mint one at m-i-n-d.ai > Settings > Developer >
# API Keys). MIND_BASE_URL is optional and defaults to https://www.m-i-n-d.ai.
# The server makes no network call at startup, so tools/list works with any
# placeholder key; tool calls need a real one.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
ENTRYPOINT ["node", "dist/cli.js"]
