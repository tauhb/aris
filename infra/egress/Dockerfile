# syntax=docker/dockerfile:1
FROM golang:1.26-bookworm AS build
WORKDIR /src
COPY machines/egress/go.mod ./
COPY machines/egress/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /aris-egress .

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /aris-egress /aris-egress
USER 65534:65534
EXPOSE 3128 7600
ENTRYPOINT ["/aris-egress"]
