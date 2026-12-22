# syntax=docker/dockerfile:1

FROM rust:1-slim-bookworm AS builder
WORKDIR /app

# Cache dependency compilation separately from source edits.
COPY Cargo.toml Cargo.lock* ./
RUN mkdir src && echo "fn main() {}" > src/main.rs \
 && cargo build --release \
 && rm -rf src

COPY migrations ./migrations
COPY src ./src
# Touch main.rs so cargo rebuilds the real binary over the dummy stub.
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 1001 appuser \
 && useradd -r -u 1001 -g 1001 -s /usr/sbin/nologin appuser

COPY --from=builder /app/target/release/guacamole-custom-api /usr/local/bin/guacamole-custom-api
USER appuser

ENV HOST=0.0.0.0 \
    PORT=3001
EXPOSE 3001

CMD ["/usr/local/bin/guacamole-custom-api"]
