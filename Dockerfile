# Tarot reading service (v5). Node 22 (built-in SQLite + HTTP) and Python 3 (pinned RNG runner, ledger).
# Debian trixie: Python 3.13 (3.12+ required for ledger float parity with historical appends).
FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 git ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
ENV NODE_ENV=production NODE_NO_WARNINGS=1 TAROT_DATA_DIR=/var/data
EXPOSE 8787
# Cap the JavaScript heap so memory is reclaimed sooner (measured use: ~40-100 MB heap, ~210-250 MB total).
CMD ["node", "--max-old-space-size=256", "service/server.mjs"]
