# DSD — Dank Server Dashboard (container build)
# Build context is the repository root:  docker build -f deploy/Dockerfile -t dsd .
FROM rust:1-bookworm AS builder
WORKDIR /build
COPY Cargo.toml VERSION ./
COPY backend ./backend
# rust-embed needs frontend/dist to exist at compile time; backend/build.rs
# creates a placeholder when this context has no frontend build. For a full
# embedded UI, build the frontend first and it will be picked up instead.
COPY frontend ./frontend
RUN cargo build --release && cp target/release/dsd /usr/local/bin/dsd

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl docker.io podman docker-compose-plugin \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /usr/local/bin/dsd /usr/local/bin/dsd
# The real frontend dist (if built) overrides the embedded placeholder:
COPY frontend/dist /app/frontend/dist
WORKDIR /app
EXPOSE 8440
ENTRYPOINT ["/usr/local/bin/dsd", "--host", "0.0.0.0", "--port", "8440", "--db", "/data/dsd.db", "--stacks-dir", "/data/stacks"]
