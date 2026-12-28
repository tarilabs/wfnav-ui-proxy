FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS widget
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY scripts/build.mjs ./scripts/
COPY widget/ ./widget/
ARG WFNAV_RESPONSES_URL
ARG WFNAV_RESPONSES_MODEL
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.24 AS build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /app
COPY go.mod *.go ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /proxy .

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=build /proxy /proxy
COPY --from=widget /app/assets ./assets
EXPOSE 8080
ENTRYPOINT ["/proxy"]
