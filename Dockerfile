FROM node:22-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* && npm i -g pnpm@10 --silent
COPY package.json pnpm-lock.yaml ./
ENV NODE_OPTIONS=--max-old-space-size=1536
RUN pnpm install --frozen-lockfile --config.dangerously-allow-all-builds=true
COPY . .
RUN DATABASE_URL_TEST=postgresql://build:build@localhost:5432/build pnpm build \
  && (test -f dist/src/main.js || (echo "dist/src/main.js not found" && exit 1))
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node", "dist/src/main.js"]
