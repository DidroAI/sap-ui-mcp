# SAP UI MCP in a container: the MCP server on stdio, for SAP Web GUI, SAP Fiori and Web Dynpro in a headless
# Chromium. SAP GUI for Windows cannot run in a container.
#
#   docker build -t sap-ui-mcp .
#   docker run -i --rm --init sap-ui-mcp
#
# Logon, client configs and volumes: docs/guides/docker.md. Base images are pinned by digest;
# Dependabot updates them (.github/dependabot.yml).

# Bun builds the package (scripts/package-workflow-compiler.mjs); only its binary is used.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS bun

FROM --platform=$BUILDPLATFORM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /src
COPY package.json bun.lock bunfig.toml tsconfig.json tsconfig.build.json ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY scripts/copy-assets.mjs scripts/package-workflow-compiler.mjs ./scripts/
COPY src ./src
# Then only the production dependencies, as bun.lock pins them.
RUN bun run build \
 && rm -rf node_modules \
 && bun install --frozen-lockfile --production --ignore-scripts

FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

LABEL org.opencontainers.image.title="SAP UI MCP" \
      org.opencontainers.image.description="MCP server that lets AI agents see and drive SAP Web GUI, SAP Fiori and Web Dynpro screens, in a headless Chromium." \
      org.opencontainers.image.source="https://github.com/DidroAI/sap-ui-mcp" \
      org.opencontainers.image.documentation="https://docs.didro.ai/sap-ui-automation/guides/docker" \
      org.opencontainers.image.licenses="MIT" \
      io.modelcontextprotocol.server.name="io.github.DidroAI/sap-ui-automation"

# SAP_WRITE is not set: as on any machine, writes are on unless -e SAP_WRITE=off.
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    SAP_SURFACES=webgui,webdynpro,fiori \
    SAP_CHROME_HEADLESS=on

WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
COPY package.json LICENSE README.md ./
COPY docker/chromium /usr/local/bin/chromium

# Chromium of the playwright-core version in bun.lock, with the system libraries and fonts it needs,
# and tini to reap the processes Chromium leaves when the server is PID 1. Playwright's list also has
# Xvfb (with Mesa and LLVM, about 170 MB) for headed browsers, and FFmpeg for videos: headless
# Chromium needs neither. Then the "node" user (uid 1000) gets the folder of the SAP window's
# profile, so that a named volume mounted there is writable.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && node node_modules/playwright-core/cli.js install --with-deps --no-shell chromium \
 && apt-get purge -y --auto-remove xvfb \
 && rm -rf /ms-playwright/ffmpeg-* \
 && ln -s "$(dirname "$(node -p 'require("playwright-core").chromium.executablePath()')")" /opt/chromium \
 && test -x /opt/chromium/chrome \
 && chmod 755 /usr/local/bin/chromium /app/dist/cli.js \
 && ln -s /app/dist/cli.js /usr/local/bin/sap-ui-automation \
 && rm -rf /var/lib/apt/lists/* /tmp/* \
 && mkdir -p /home/node/.local/share/sap-ui-automation \
 && chown -R node:node /home/node

USER node
WORKDIR /home/node

# No argument: the MCP server on stdio. Any other: a CLI command, such as doctor or sessions.
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "node", "/app/dist/cli.js"]
