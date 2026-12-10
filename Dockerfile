FROM node:22-bookworm-slim

# Render exposes reserved deploy metadata as Docker build args.
# Declare the non-secret values so Vite can embed the exact frontend revision.
ARG RENDER_GIT_COMMIT
ARG RENDER_SERVICE_ID

WORKDIR /app

# Prisma's Linux query engine needs OpenSSL libraries. Install them explicitly
# so Prisma can select the correct engine target instead of guessing.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

RUN npx prisma generate
RUN npm run build \
  && npm run verify:build-commit

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# Run Prisma setup before starting the web server. This also applies migrations
# on Render Free services, where Render's separate pre-deploy command is unavailable.
# "prisma migrate deploy" is safe to repeat and skips already-applied migrations.
CMD ["npm", "run", "docker-start"]
