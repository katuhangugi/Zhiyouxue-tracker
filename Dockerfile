# ── Stage 1: deps ───────────────────────────────────────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app

# Only copy manifests first so the layer is cached unless they change
COPY package.json package-lock.json ./

# Install production-only deps (no electron / electron-builder)
RUN npm ci --omit=dev --ignore-scripts

# ── Stage 2: runtime ─────────────────────────────────────────────────────────
FROM node:20-alpine AS runtime
WORKDIR /app

# Non-root user for security
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

# Copy production node_modules from deps stage
COPY --from=deps /app/node_modules ./node_modules

# Copy only the files the server actually needs
COPY server/   ./server/
COPY src/      ./src/
COPY package.json ./

USER appuser

# The Express server listens on this port (set via env or defaults to 3000)
EXPOSE 3000

# Health-check so Docker / compose know when the server is ready
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/stats || exit 1

CMD ["node", "server/server.js"]
