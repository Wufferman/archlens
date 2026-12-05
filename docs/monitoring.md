# Monitoring: logs and metrics

archlens writes JSON logs to stdout, as always. It can also send them to **Grafana Loki** or to any
**OpenTelemetry** logs endpoint, and it can serve **Prometheus** metrics at `/metrics`. All of
this is off until you configure it, and nothing is sent anywhere else (no telemetry).

## Prometheus metrics (`/metrics`)

The endpoint only exists when credentials are set, and it refuses every request without them.
Choose one of:

| Variable                                | What Prometheus sends                 |
| --------------------------------------- | ------------------------------------- |
| `METRICS_TOKEN` (16+ characters)        | `Authorization: Bearer <token>`       |
| `METRICS_USERNAME` + `METRICS_PASSWORD` | Basic auth (password: 12+ characters) |

`METRICS_TOKEN_FILE` and `METRICS_PASSWORD_FILE` read the value from a file (Docker secrets).
Sign-in sessions and `MCP_TOKEN` do not open `/metrics`: it has its own credentials, so a scraper
can't edit landscapes and a person can't read metrics by accident.

```yaml
# prometheus.yml
scrape_configs:
  - job_name: archlens
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/archlens-token
    static_configs:
      - targets: ['archlens.example.com'] # the web container proxies /metrics, or server:3000
```

What is measured:

| Metric                                   | Type                             | Labels                      |
| ---------------------------------------- | -------------------------------- | --------------------------- |
| `archlens_http_requests_total`           | counter                          | `method`, `route`, `status` |
| `archlens_http_request_duration_seconds` | histogram                        | `method`, `route`           |
| `archlens_model_changes_total`           | counter                          |                             |
| `archlens_live_clients`                  | gauge                            |                             |
| `archlens_landscapes`                    | gauge                            |                             |
| `archlens_database_up`                   | gauge                            |                             |
| `archlens_info`                          | gauge                            | `version`, `driver`         |
| `process_*`, `nodejs_*`                  | standard Node.js process metrics |                             |

`route` is the route template (`/api/objects/:id`), never the URL, so no ids or names end up in
Prometheus and the number of series stays small. Live streams (`/api/live`) are counted but left
out of the latency histogram, because they stay open for hours.

## Shipping logs

Every line still goes to stdout. Shipping happens in the background: archlens never waits for the
log service, and when it is unreachable lines are kept (up to 10,000), retried, and then dropped
with one warning a minute on stderr. Before a line goes anywhere, secrets are removed:
`Authorization` and `Cookie` headers, fields such as `password`, `token` and `clientSecret`, and
OAuth `code`/`state` values in URLs.

### Grafana Loki

| Variable                          | Example                                           |
| --------------------------------- | ------------------------------------------------- |
| `LOKI_URL`                        | `http://loki:3100` (the push path is added)       |
| `LOKI_USERNAME` + `LOKI_PASSWORD` | Grafana Cloud: user id and an access policy token |
| `LOKI_TOKEN`                      | a bearer token, for a gateway in front of Loki    |
| `LOKI_TENANT`                     | `X-Scope-OrgID` for multi-tenant Loki             |
| `LOKI_LABELS`                     | `env=prod,team=architecture`                      |

Streams are labelled `service_name="archlens"`, `level` and your labels; the line itself stays
JSON, so `{service_name="archlens"} | json | res_statusCode >= 500` works in Grafana.

### OpenTelemetry (Grafana Alloy, Datadog, New Relic, Honeycomb, Elastic, …)

The standard variables, with the `http/json` protocol:

| Variable                           | Example                                     |
| ---------------------------------- | ------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`      | `http://alloy:4318` (`/v1/logs` is added)   |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | the full logs URL, used as is               |
| `OTEL_EXPORTER_OTLP_HEADERS`       | `api-key=…` (URL-encoded `key=value` pairs) |
| `OTEL_SERVICE_NAME`                | `archlens` (default)                        |
| `OTEL_RESOURCE_ATTRIBUTES`         | `deployment.environment=prod`               |

`OTEL_EXPORTER_OTLP_HEADERS_FILE` reads the headers from a file. Loki and OpenTelemetry can be
used together.

## Everything in one go: the `monitoring` compose profile

Prometheus, Loki and Grafana, already connected, with an archlens dashboard (requests, errors,
latency, people editing live, model changes, memory, and the logs). Add to `.env`:

```bash
METRICS_TOKEN=change-me-to-a-long-random-string
LOKI_URL=http://loki:3100
GRAFANA_ADMIN_PASSWORD=change-me
```

```bash
docker compose --profile monitoring up --build -d
```

![The archlens dashboard in Grafana](screenshots/monitoring-grafana.png)

Grafana is at http://localhost:3001 (user `admin`), Prometheus at http://localhost:9090. Both only
listen on this machine. Combine with a database profile as usual (`--profile postgres --profile
monitoring`), or set `COMPOSE_PROFILES=monitoring` in `.env`.
