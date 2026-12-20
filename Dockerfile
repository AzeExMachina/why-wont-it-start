FROM --platform=$BUILDPLATFORM node:24-alpine AS ui-builder
WORKDIR /ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci
COPY ui/ ./
RUN npm run build

FROM alpine:3
LABEL org.opencontainers.image.title="Why Won't It Start?" \
      org.opencontainers.image.description="See how your Compose stack came up, and why parts of it didn't." \
      org.opencontainers.image.vendor="Davide Aldegheri" \
      com.docker.desktop.extension.api.version=">= 0.3.3" \
      com.docker.desktop.extension.icon="https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/icon.svg" \
      com.docker.extension.screenshots='[{"alt":"Startup timeline","url":"https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/docs/timeline.png"},{"alt":"Findings, root cause first","url":"https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/docs/findings.png"},{"alt":"Live service map","url":"https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/docs/map.png"}]' \
      com.docker.extension.detailed-description="<p>Pick a Compose project and see a live startup timeline, plain-language findings (crash loops, failing healthchecks, port conflicts, out-of-memory kills, blocked dependencies) and a live service map. Read-only.</p>" \
      com.docker.extension.publisher-url="https://davidealdegheri.dev" \
      com.docker.extension.changelog="<p>0.2.0: a 3D view of the service map, with a floor for each network.</p>" \
      com.docker.extension.categories="utility-tools"
COPY metadata.json icon.svg ./
COPY --from=ui-builder /ui/build ui
