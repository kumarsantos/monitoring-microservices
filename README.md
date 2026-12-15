# nest-kafka

A NestJS + [Nx](https://nx.dev) monorepo focused on **production-grade observability**: a NestJS service exposes Prometheus metrics, Prometheus scrapes, evaluates alert rules, and Grafana renders a provisioned dashboard.

The application is intentionally small (`GET /api`, `GET /api/health`, `GET /api/metrics`) so the monitoring pipeline is the main subject: how metrics are produced, labelled, scraped, alerted on, and visualized.

## Table of contents

- [What's in the repo](#whats-in-the-repo)
- [Architecture](#architecture)
- [Metrics reference](#metrics-reference)
- [How the app produces metrics](#how-the-app-produces-metrics)
- [Monitoring stack](#monitoring-stack)
- [Prometheus configuration and alerts](#prometheus-configuration-and-alerts)
- [Grafana provisioning and dashboard](#grafana-provisioning-and-dashboard)
- [Getting started](#getting-started)
- [API](#api)
- [Configuration reference](#configuration-reference)
- [PromQL cookbook](#promql-cookbook)
- [Common commands](#common-commands)
- [Troubleshooting](#troubleshooting)
- [Tech stack](#tech-stack)
- [Notes and limitations](#notes-and-limitations)

## What's in the repo

| Path | Type | Description |
| --- | --- | --- |
| `monitoring-service/` | NestJS app (`@org/monitoring-service`) | HTTP API + Prometheus metrics. Global prefix `api`, port `3000` (`PORT` overridable). |
| `monitoring-service-e2e/` | E2E tests (`@org/monitoring-service-e2e`) | Jest + axios e2e scaffold. |
| `monitoring/prometheus.rules.yml` | Prometheus rules | 7 alerting rules for availability, errors, latency, CPU, memory, event-loop lag, and in-flight requests. |
| `monitoring/grafana/provisioning/` | Grafana provisioning | Declarative datasource (`Prometheus (provisioned)`) and dashboard provider. |
| `monitoring/grafana/dashboards/nest-service.json` | Grafana dashboard | "Nest Service - Production" — 11 panels. |
| `prometheus.yml` | Prometheus config | 15s scrape/evaluation, `nestjs-app` target, rule file. |
| `docker-compose.yml` | Infrastructure | Prometheus, Grafana, and legacy Kong/Vault services. |
| `kong/` | Kong config (legacy) | Kept from an earlier iteration; not used by the monitoring flow (see [Troubleshooting](#troubleshooting)). |
| `packages/` | Placeholder | Reserved for shared Nx libraries. |

> The git history contains older iterations (`gateway`, `payment`, `user-service`, CQRS, Kafka, Redis, Vault). The working tree is now the monitoring service plus the observability stack.

## Architecture

```
  HTTP :3000
      │
      ▼
┌────────────────────────────────────────────┐
│ monitoring-service (NestJS)                │
│                                            │
│  GET /api              → hello             │
│  GET /api/health       → liveness          │
│  GET /api/metrics      → Prometheus text   │
│                                            │
│  MetricsInterceptor    → HTTP RED metrics  │
│  MetricsService        → CPU/mem sampler   │
│  PrometheusModule      → default metrics   │
└───────────────┬────────────────────────────┘
                │  pull every 15s  (GET /api/metrics)
                ▼
┌────────────────────────────────────────────┐
│ Prometheus :9090                           │
│  scrape config + alert rules               │
└───────────────┬────────────────────────────┘
                │  PromQL
                ▼
┌────────────────────────────────────────────┐
│ Grafana :3001                              │
│  provisioned datasource + dashboard        │
└────────────────────────────────────────────┘
```

Prometheus runs in a container and scrapes the host app at `host.docker.internal:3000`. Grafana talks to Prometheus over the compose network at `http://prometheus:9090`.

## Metrics reference

All custom metrics are prefixed with `nestjs_`, and every metric gets the default label `app="monitoring-service"`. Prometheus adds `job="nestjs-app"` and `instance="host.docker.internal:3000"` at scrape time.

### Custom application metrics

| Metric | Type | Labels | Description |
| --- | --- | --- | --- |
| `nestjs_http_request_total` | counter | `method`, `route`, `status_code` | Total HTTP requests handled. |
| `nestjs_http_request_errors_total` | counter | `method`, `route`, `status_code` | Requests that responded `4xx`/`5xx`. |
| `nestjs_http_request_duration_seconds` | histogram | `method`, `route`, `status_code` | Request duration; buckets `5ms … 10s`. |
| `nestjs_http_requests_in_flight` | gauge | — | Requests currently being processed. |
| `nestjs_process_cpu_utilization_ratio` | gauge | — | CPU used as a ratio `0–1` of total CPU capacity (averaged over 5s, normalized by core count). |
| `nestjs_process_memory_usage_bytes` | gauge | `type` = `rss`, `heap_used`, `heap_total`, `external` | Process memory in bytes. |
| `nestjs_process_uptime_seconds` | gauge | — | Process uptime. |
| `nestjs_app_info` | gauge | `version`, `node_version` | Static metadata, always `1`. |

### Default `prom-client` metrics

`PrometheusModule.register({ defaultMetrics: { enabled: true } })` collects the standard Node/process metrics:

| Metric | Type | Notes |
| --- | --- | --- |
| `process_cpu_user_seconds_total`, `process_cpu_system_seconds_total` | counter | Raw cumulative CPU; use `rate()` for per-second usage. |
| `process_resident_memory_bytes` | gauge | Process RSS. |
| `process_start_time_seconds` | gauge | Process start time. |
| `nodejs_eventloop_lag_seconds` + `_mean/_p50/_p90/_p99/_max/_min/_stddev` | gauge | Event-loop lag distribution. |
| `nodejs_eventloop_utilization_histogram`, `nodejs_eventloop_utilization_summary` | histogram/summary | Event-loop utilization. |
| `nodejs_gc_duration_seconds` | histogram | GC time by `kind` (`minor`, `major`, …). |
| `nodejs_heap_size_used_bytes`, `nodejs_heap_size_total_bytes` | gauge | V8 heap. |
| `nodejs_heap_space_size_used/total/available_bytes` | gauge | Per heap space. |
| `nodejs_external_memory_bytes` | gauge | C++ objects bound to JS. |
| `nodejs_active_handles/_requests` and `_total` variants | gauge | Active libuv resources. |
| `nodejs_version_info` | gauge | Node version metadata. |

## How the app produces metrics

Key files:

- `monitoring-service/src/app/app.module.ts` — registers `PrometheusModule`, all metric providers, `MetricsService`, and the global interceptor.
- `monitoring-service/src/app/metrics/metrics.providers.ts` — declares counters, gauges, and the histogram via `makeCounterProvider` / `makeGaugeProvider` / `makeHistogramProvider`.
- `monitoring-service/src/app/metrics/metrics.interceptor.ts` — HTTP instrumentation.
- `monitoring-service/src/app/metrics/metrics.service.ts` — periodic CPU/memory sampler.
- `monitoring-service/src/app/metrics/metrics.constants.ts` — metric name constants.

### Module wiring

```ts
PrometheusModule.register({
  defaultMetrics: { enabled: true },       // Node/process metrics
  defaultLabels: { app: 'monitoring-service' },
});
```

The interceptor is registered globally:

```ts
{ provide: APP_INTERCEPTOR, useClass: MetricsInterceptor }
```

### HTTP instrumentation (`MetricsInterceptor`)

For every matched controller route:

1. Increments `nestjs_http_requests_in_flight`.
2. Starts a high-resolution timer (`process.hrtime.bigint()`).
3. On completion, records the duration in the histogram and increments `nestjs_http_request_total`.
4. If the status is `>= 400` (or the handler threw, treated as `500`), increments `nestjs_http_request_errors_total`.
5. Decrements in-flight in `finalize()`, so it runs once even on errors.

Design choices:

- **Low-cardinality route labels.** The `route` label is derived from Nest controller/handler metadata (`@Controller()` + `@Get()`), not the raw URL. Dynamic path params do not explode label cardinality.
- **Metrics endpoint is excluded.** `/api/metrics` is skipped so scraping the endpoint does not instrument itself.
- **Single recording.** `finalize()` guarantees one observation per request; `tap({ error })` flags failures so thrown exceptions are counted as `500` even though Nest's exception filter writes the response afterwards.

### CPU and memory sampler (`MetricsService`)

CPU is sampled every 5 seconds:

```
ratio = (Δ process.cpuUsage(user + system) in µs / Δ wall-clock in µs) / os.cpus().length
```

The result is clamped to `0…1` and written to `nestjs_process_cpu_utilization_ratio`. It is an **average over the sampling window**, not an instantaneous reading. The same tick records `rss`, `heap_used`, `heap_total`, `external`, and process uptime. The interval is `unref()`ed so it never keeps the process alive, and it is cleared on module destroy.

`nestjs_app_info` is set once at startup with `npm_package_version` (or `1.0.0`) and `process.version`.

## Monitoring stack

`docker-compose.yml` defines four services on the `monitoring` bridge network:

| Service | Image | Host port | Purpose |
| --- | --- | --- | --- |
| `prometheus` | `prom/prometheus:v3.17.0` | `9090` | Scrapes the app, stores TSDB in `prometheus_data`, evaluates alert rules. |
| `grafana` | `grafana/grafana:13.3.3` | `3001` → container `3000` | Dashboards and datasource, data in `grafana_data`. Admin `admin` / `admin`. |
| `kong` | `kong:3.8` | `8000`, `8001` | Legacy API gateway from an earlier iteration. Not used by monitoring. |
| `vault` | `hashicorp/vault:latest` | `8200` | Dev-mode Vault (`server -dev`) from an earlier iteration. Root token `my-super-secret-token`. |

Prometheus and Grafana are the only services required for observability:

```sh
docker compose up -d prometheus grafana
```

Grafana is published on **3001** on purpose: NestJS uses 3000, and inside the Grafana container the UI still listens on 3000.

## Prometheus configuration and alerts

`prometheus.yml`:

```yaml
global:
  scrape_interval: 15s
  evaluation_interval: 15s

rule_files:
  - /etc/prometheus/prometheus.rules.yml

scrape_configs:
  - job_name: 'prometheus'
    static_configs:
      - targets: ['localhost:9090']
  - job_name: 'nestjs-app'
    metrics_path: /api/metrics
    static_configs:
      - targets: ['host.docker.internal:3000']
```

The config is validated in CI/local with:

```sh
docker run --rm --entrypoint promtool \
  -v "$PWD/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
  -v "$PWD/monitoring/prometheus.rules.yml:/etc/prometheus/prometheus.rules.yml:ro" \
  prom/prometheus:v3.17.0 check config /etc/prometheus/prometheus.yml
```

### Alert rules (`monitoring/prometheus.rules.yml`)

| Alert | Expression (summary) | For | Severity |
| --- | --- | --- | --- |
| `NestJsAppDown` | `up{job="nestjs-app"} == 0` | 1m | critical |
| `HighHttpErrorRate` | error rate `> 5%` from request counters | 5m | warning |
| `HighHttpLatencyP95` | p95 `> 500ms` from the duration histogram | 5m | warning |
| `HighCpuUtilization` | `nestjs_process_cpu_utilization_ratio > 0.8` | 5m | warning |
| `HighMemoryUsage` | RSS `> 512 MiB` | 5m | warning |
| `HighEventLoopLag` | `nodejs_eventloop_lag_p99_seconds > 0.1` | 5m | warning |
| `TooManyInFlightRequests` | `nestjs_http_requests_in_flight > 100` | 2m | warning |

Inspect them at `http://localhost:9090/alerts` or via `GET /api/v1/rules`.

## Grafana provisioning and dashboard

Everything is file-based and reproducible; no clicking required.

- **Datasource:** `monitoring/grafana/provisioning/datasources/grafana-datasources.yml`
  - Name `Prometheus (provisioned)`, uid `prometheus-provisioned`, URL `http://prometheus:9090`.
  - The file is deliberately **not** named `prometheus.yml` to avoid editors applying the Prometheus JSON schema to Grafana's YAML.
- **Dashboard provider:** `monitoring/grafana/provisioning/dashboards/dashboards.yml`
  - Loads JSON dashboards from `/var/lib/grafana/dashboards` into the `Nest` folder.
- **Dashboard:** `monitoring/grafana/dashboards/nest-service.json`
  - UID `nest-production`, title **Nest Service - Production**, refresh `15s`, default range `now-30m`.

Dashboard panels:

| Panel | Type | What it shows |
| --- | --- | --- |
| Scrape Target Up | stat | `up{job="nestjs-app"}` |
| Uptime | stat | `nestjs_process_uptime_seconds` |
| In-Flight Requests | stat | `nestjs_http_requests_in_flight` |
| Error Rate (5m) | stat | error ratio as a percentage |
| CPU Utilization | timeseries | utilization ratio + user/system CPU rates |
| Memory Usage | timeseries | RSS / heap / external |
| HTTP Request Rate by Status | timeseries | `rate(nestjs_http_request_total)` per status |
| HTTP Latency Percentiles | timeseries | p50 / p95 / p99 |
| In-Flight Requests | timeseries | concurrent requests over time |
| Event Loop Lag (p99) | timeseries | mean and p99 lag |
| GC Duration Rate | timeseries | GC time per second by `kind` |

Mounts in `docker-compose.yml`:

```yaml
volumes:
  - ./monitoring/grafana/provisioning:/etc/grafana/provisioning:ro
  - ./monitoring/grafana/dashboards:/var/lib/grafana/dashboards:ro
```

Also mounted into Grafana:

- `grafana_data` → `/var/lib/grafana` (persisted state)
- `prometheus_data` → `/prometheus` (TSDB)

> An earlier manually-created datasource `prometheus` and dashboard `Nest App` may still exist in the Grafana volume. The provisioned datasource/dashboard are the source of truth for new work.

## Getting started

### Prerequisites

- Node.js 20+ (Node 24 LTS recommended; the app also runs on newer versions)
- npm 11.x
- Docker with Compose (Docker Desktop or Rancher Desktop on macOS/Windows)

### 1. Install dependencies

```sh
npm install
```

### 2. Run the NestJS service

```sh
npx nx serve @org/monitoring-service
```

Serves on `http://localhost:3000` with the global prefix `api`. The serve target is continuous and rebuilds on changes.

### 3. Start Prometheus and Grafana

```sh
docker compose up -d prometheus grafana
```

- Prometheus: http://localhost:9090
- Grafana: http://localhost:3001 (`admin` / `admin`)

> `docker compose up -d` also starts the legacy Kong and Vault services. Prefer the explicit service list above unless you are working on those.

### 4. Verify the app

```sh
curl http://localhost:3000/api
# Hello world!, Nest JS App Monitoring

curl http://localhost:3000/api/health
# {"status":"ok","uptime":12.34}

curl http://localhost:3000/api/metrics | head
# # HELP nestjs_http_request_total ...
```

### 5. Generate traffic

The dashboard is more interesting with requests flowing:

```sh
for i in $(seq 1 50); do
  curl -s -o /dev/null http://localhost:3000/api
  curl -s -o /dev/null http://localhost:3000/api/health
done
```

Wait for one scrape interval (15s).

### 6. Verify Prometheus

```sh
# Targets: both should be UP
open http://localhost:9090/targets

# Or via API
curl -s 'http://localhost:9090/api/v1/query?query=up' | jq
curl -s 'http://localhost:9090/api/v1/query?query=nestjs_process_cpu_utilization_ratio' | jq
```

### 7. Open the dashboard

http://localhost:3001 → folder **Nest** → **Nest Service - Production**.

Give it a minute: the gauge sampler runs every 5s, Prometheus scrapes every 15s, and the dashboard refreshes every 15s.

## API

All routes are under the global prefix `api` on port `3000`.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api` | Returns `Hello world!, Nest JS App Monitoring`. |
| `GET` | `/api/health` | Returns `{ "status": "ok", "uptime": <seconds> }`. |
| `GET` | `/api/metrics` | Prometheus exposition format. Excluded from HTTP self-instrumentation. |

## Configuration reference

| Setting | Value | Where |
| --- | --- | --- |
| App port | `process.env.PORT` or `3000` | `monitoring-service/src/main.ts` |
| Route prefix | `api` | `monitoring-service/src/main.ts` |
| Scrape interval | `15s` | `prometheus.yml` |
| Evaluation interval | `15s` | `prometheus.yml` |
| Scrape target | `host.docker.internal:3000` | `prometheus.yml` |
| Metrics path | `/api/metrics` | `prometheus.yml` |
| CPU/memory sample interval | `5000ms` | `monitoring-service/src/app/metrics/metrics.service.ts` |
| App label | `app="monitoring-service"` | `monitoring-service/src/app/app.module.ts` |
| Histogram buckets | `0.005 … 10` seconds | `monitoring-service/src/app/metrics/metrics.providers.ts` |
| Prometheus host port | `9090` | `docker-compose.yml` |
| Grafana host port | `3001` → container `3000` | `docker-compose.yml` |
| Grafana admin | `admin` / `admin` | `docker-compose.yml` |
| Provisioned datasource UID | `prometheus-provisioned` | `monitoring/grafana/provisioning/datasources/grafana-datasources.yml` |
| Dashboard UID | `nest-production` | `monitoring/grafana/dashboards/nest-service.json` |

## PromQL cookbook

> Queries below use Grafana's `$__rate_interval`. In the Prometheus UI, replace it with a fixed range such as `[5m]`.

```promql
# Requests per second
sum(rate(nestjs_http_request_total[$__rate_interval]))

# Requests per second by status code
sum by (status_code) (rate(nestjs_http_request_total[$__rate_interval]))

# Error rate (0..1)
sum(rate(nestjs_http_request_errors_total[$__rate_interval]))
  / clamp_min(sum(rate(nestjs_http_request_total[$__rate_interval])), 1e-9)

# p95 latency
histogram_quantile(
  0.95,
  sum by (le) (rate(nestjs_http_request_duration_seconds_bucket[$__rate_interval]))
)

# CPU utilization (0..1)
nestjs_process_cpu_utilization_ratio

# CPU cores used (derived from raw CPU counters)
sum(rate(process_cpu_seconds_total[$__rate_interval]))

# Memory by type
nestjs_process_memory_usage_bytes

# Event-loop p99 lag
nodejs_eventloop_lag_p99_seconds

# GC time per second by kind
sum by (kind) (rate(nodejs_gc_duration_seconds_sum[$__rate_interval]))

# Scrape health
up{job="nestjs-app"}
```

## Common commands

```sh
# App
npx nx serve @org/monitoring-service          # run on :3000 (watch mode)
npx nx build @org/monitoring-service          # production build
npx nx typecheck @org/monitoring-service      # type check
npx nx e2e @org/monitoring-service-e2e        # e2e tests (spec still the Nx scaffold)
npx nx graph                                  # project graph

# Direct TypeScript check (bypasses Nx sync quirks)
npx tsc -p monitoring-service/tsconfig.app.json --noEmit

# Infrastructure
docker compose up -d prometheus grafana       # monitoring stack
docker compose up -d --force-recreate prometheus grafana   # apply config changes
docker compose logs -f prometheus             # follow logs
docker compose restart grafana                # re-read provisioning
docker compose ps                             # status

# Prometheus config/rules validation
docker run --rm --entrypoint promtool \
  -v "$PWD/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
  -v "$PWD/monitoring/prometheus.rules.yml:/etc/prometheus/prometheus.rules.yml:ro" \
  prom/prometheus:v3.17.0 check config /etc/prometheus/prometheus.yml

# Useful endpoints
curl http://localhost:9090/-/ready
curl http://localhost:9090/api/v1/targets
curl http://localhost:9090/api/v1/rules
curl -u admin:admin http://localhost:3001/api/health
```

## Troubleshooting

### Prometheus target is DOWN with `dial tcp 172.17.0.1:3000: connect: connection refused`

This was the most common issue. Cause: the `prometheus` service had

```yaml
extra_hosts:
  - 'host.docker.internal:host-gateway'
```

On Docker Desktop/Rancher this resolves `host.docker.internal` to the **default bridge** gateway (`172.17.0.1`), which is unreachable from the compose network (e.g. `172.24.0.0/16`). The scrape fails, `up = 0`, and Grafana shows "no data".

Fix: remove the `extra_hosts` override and let Docker's built-in `host.docker.internal` DNS resolve. Then recreate Prometheus:

```sh
docker compose up -d --force-recreate prometheus
docker compose exec prometheus cat /etc/hosts   # no 172.17.0.1 host.docker.internal entry
```

On Linux, `host.docker.internal` may not exist at all; either run the app in Compose, or point the target at the host IP / use `host-gateway` with the correct network.

### Grafana shows "no data"

1. Check Prometheus targets: http://localhost:9090/targets — `nestjs-app` must be `UP`.
2. Hit the app so counters advance: `curl http://localhost:3000/api`.
3. Wait one scrape (15s) and one sampler tick (5s).
4. Make sure the dashboard uses the provisioned datasource (`prometheus-provisioned`).

### YAML editor error: `Property apiVersion is not allowed` / `Property datasources is not allowed`

The Grafana datasource provisioning file was named `prometheus.yml`, so the editor applied the Prometheus JSON schema to Grafana YAML. It has been renamed to `grafana-datasources.yml`; Grafana scans the whole directory, so the filename is irrelevant to Grafana. Reopen the file if the editor cached diagnostics.

### Port already in use

- `3000` is the NestJS app.
- `3001` is Grafana (to avoid the clash with the app).
- `9090` is Prometheus, `8200` is Vault, `8000`/`8001` are Kong.

Run the app on another port with `PORT=3010 npx nx serve @org/monitoring-service` and update the Prometheus target accordingly.

### Kong keeps restarting (`/kong/declarative/kong.yml: Is a directory`)

Kong is legacy in this repo and expects a declarative config **file** at `kong/kong.yml`. The path is currently an empty directory, so Kong cannot start. It is not needed for monitoring; start only `prometheus` and `grafana`:

```sh
docker compose up -d prometheus grafana
```

If you want Kong back, restore a valid `kong/kong.yml` file and restart the service.

### Dashboard empty right after `docker compose up`

Provisioning is fast, but there is no data until the first scrape. Generate traffic and wait ~15s.

### `npx nx ...` reports "The workspace is out of sync"

Nx may run a TypeScript sync step. If it blocks you, the direct compiler is a reliable fallback:

```sh
npx tsc -p monitoring-service/tsconfig.app.json --noEmit
```

## Tech stack

| Layer | Technology |
| --- | --- |
| Monorepo | [Nx](https://nx.dev) 24 |
| Framework | [NestJS](https://nestjs.com) 12 (`@nestjs/platform-express`) |
| Metrics library | [`prom-client`](https://github.com/siimon/prom-client) 15 + [`@willsoto/nestjs-prometheus`](https://github.com/willsoto/nestjs-prometheus) 7 |
| Metrics store | [Prometheus](https://prometheus.io) `v3.17.0` |
| Dashboards | [Grafana](https://grafana.com) `13.3.3` |
| Language/tooling | TypeScript 6, webpack, Jest 30, Prettier |
| Legacy extras | Kong 3.8, HashiCorp Vault (dev mode) |

## Notes and limitations

- **CPU is averaged, not instantaneous.** `nestjs_process_cpu_utilization_ratio` is computed over the 5s sampling window and normalized by `os.cpus().length`. For per-core detail use `rate(process_cpu_user_seconds_total[1m])` / `rate(process_cpu_system_seconds_total[1m])`.
- **Single scrape target.** `prometheus.yml` lists one static target. For multiple replicas, add targets or use service discovery and keep an `instance`/`pod` label.
- **Route labels are templates.** Because the `route` label comes from controller/handler metadata, path parameters are not expanded; cardinality stays low.
- **Thrown exceptions are recorded as `500`.** The interceptor finalizes before Nest's exception filter writes a possibly different status.
- **Metrics are in-process.** If the app restarts, counters reset; Prometheus retains history in the `prometheus_data` volume.
- **Duplicate datasource/dashboard may exist.** The Grafana volume can still hold the earlier manually-created `prometheus` datasource and `Nest App` dashboard. Provisioned assets (`prometheus-provisioned`, `nest-production`) are reproducible from the repo.
- **Kong and Vault are legacy.** They remain in `docker-compose.yml` from earlier iterations but are not part of the monitoring pipeline. Vault runs in dev mode with a static root token and is not production-safe.
- **The e2e spec is still the Nx scaffold** (`GET /api` → `{ message: 'Hello API' }`) and does not yet assert the current response or metrics.
