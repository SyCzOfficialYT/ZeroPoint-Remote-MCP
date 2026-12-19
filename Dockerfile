FROM node:24-bookworm-slim
ARG ZP_BUILD_REVISION=unknown
LABEL org.opencontainers.image.revision=${ZP_BUILD_REVISION}
WORKDIR /app
COPY --chown=node:node gateway/package.json gateway/package-lock.json ./
# The relay never executes device tools. Install only gateway dependencies.
RUN chmod 0644 package.json package-lock.json && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node src/ ./src/
COPY --chown=node:node web/ ./web/
RUN mkdir -p /app/state && chown node:node /app/state
USER node
ENV NODE_ENV=production ZP_BIND=0.0.0.0 ZP_PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","src/gateway.mjs"]
