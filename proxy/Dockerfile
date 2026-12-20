# syntax=docker/dockerfile:1
FROM golang:1.23-alpine AS builder
WORKDIR /src

# Build flags: pass --build-arg BUILD_TAGS=tsnet to embed real Tailscale WireGuard tsnet
ARG BUILD_TAGS=""
RUN apk add --no-cache git ca-certificates

COPY go.mod ./
COPY . .

RUN if [ "$BUILD_TAGS" = "tsnet" ]; then go get tailscale.com/tsnet@v1.78.1 && go mod tidy; fi
RUN go test -v ./...
RUN CGO_ENABLED=0 GOOS=linux go build -tags "${BUILD_TAGS}" -trimpath -ldflags="-s -w" -o /out/frostlock-proxy ./cmd/frostlock-proxy

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=builder /out/frostlock-proxy /frostlock-proxy
USER nonroot:nonroot
EXPOSE 8443
ENTRYPOINT ["/frostlock-proxy"]
