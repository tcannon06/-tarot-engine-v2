# Tarot reading service (v5). Node 22 (built-in SQLite + HTTP) and Python 3 (pinned RNG runner, ledger).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 git ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
ENV NODE_ENV=production NODE_NO_WARNINGS=1 TAROT_DATA_DIR=/var/data
EXPOSE 8787
CMD ["node", "service/server.mjs"]
