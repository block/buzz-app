# The plain buzz-agent-host image: Node, git, ca-certificates, ripgrep, the
# bundled host and the helper command watches run under. It has no agent tools; operators add the ones they run
# (see chart/README.md). Build from the repository root:
#   docker build -f deploy/buzz-agent-host/Dockerfile -t buzz-agent-host .
FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm run buzz-agent-host

# The command helper, built alone with the workspace's pinned versions, on
# the same Debian release as the Node stages so it loads in the final image.
FROM rust:1.100.1-slim-bookworm AS helper
WORKDIR /helper
COPY crates/agent-command .
COPY Cargo.lock .
# Drop the workspace's other packages from the lock, keeping every pinned
# version, so the locked build sees a lock for this crate alone.
RUN cargo update --workspace && cargo build --release --locked

FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git ripgrep tini \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/dist-headless/buzz-agent-host.mjs /opt/buzz-agent-host/
COPY --from=helper /helper/target/release/buzz-agent-command /usr/local/bin/
# Fails the build if the helper cannot load here, e.g. on a newer glibc.
RUN buzz-agent-command > /dev/null
ENV BUZZ_AGENT_HOST_DATA=/data
# Pi keeps its packages and conversations here, so they survive the pod.
ENV XDG_DATA_HOME=/data/share
# The tools' sign-ins and conversations (~/.claude, ~/.codex) and the agents'
# default work folder (~/.buzz) live in the home folder, so it is on the
# volume too; the host makes it at startup, since the volume hides the image's.
ENV HOME=/data/home
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
# The helper refuses to run under PID 1, so Node runs under an init.
ENTRYPOINT ["tini", "--", "node", "/opt/buzz-agent-host/buzz-agent-host.mjs"]
CMD ["run"]
