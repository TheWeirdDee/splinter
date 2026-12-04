FROM node:22-bookworm-slim

# kiro-cli is the client under test. Its installer needs bash, curl, unzip and sha256sum (coreutils).
RUN apt-get update \
 && apt-get install -y --no-install-recommends bash ca-certificates curl unzip \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY engine ./engine
COPY server ./server
COPY web ./web
COPY cases ./cases
COPY evidence ./evidence
COPY export-template ./export-template
COPY scripts ./scripts
# Writable data directory owned by the runtime user; a named volume mounted here inherits that ownership.
RUN mkdir -p /data && chown node:node /data
COPY docker-entrypoint.sh /usr/local/bin/splinter-entrypoint
COPY scripts/kiro-login.sh /usr/local/bin/splinter-kiro-login
RUN chmod 0755 /usr/local/bin/splinter-entrypoint /usr/local/bin/splinter-kiro-login

USER node
# Pinned so recorded evidence names the exact client version, with self-updates off so the pin holds at run time
# (without it the running container updated itself from 3.8.1 to 3.8.2). Override with --build-arg KIRO_VERSION=...
# Build with --build-arg KIRO_VERSION=none to skip the client (the UI and reference side still run).
ARG KIRO_VERSION=3.8.1
RUN if [ "$KIRO_VERSION" != "none" ]; then \
      curl -fsSL https://cli.kiro.dev/install | bash -s -- --version "$KIRO_VERSION" \
      && /home/node/.local/bin/kiro-cli --version \
      && /home/node/.local/bin/kiro-cli settings app.disableAutoupdates true; \
    fi
ENV PATH=/home/node/.local/bin:$PATH \
    HOST=0.0.0.0 PORT=8080 SPLINTER_MODE=public SPLINTER_DATA_DIR=/data \
    SPLINTER_KIRO_BIN=kiro-cli
# Kiro sign-in: run `splinter-kiro-login` once in the container (device flow; stored on the /data volume), or set
# KIRO_API_KEY from the host's secret store. Never a build arg.
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Start as root only so the entrypoint can take ownership of a host-mounted /data volume; it then runs Splinter as node.
USER root
ENTRYPOINT ["splinter-entrypoint"]
CMD ["node", "server/index.mjs"]
