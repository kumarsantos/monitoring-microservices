import {
  makeCounterProvider,
  makeGaugeProvider,
  makeHistogramProvider,
} from '@willsoto/nestjs-prometheus';
import {
  METRIC_APP_INFO,
  METRIC_CPU_UTILIZATION,
  METRIC_HTTP_DURATION_SECONDS,
  METRIC_HTTP_ERRORS_TOTAL,
  METRIC_HTTP_IN_FLIGHT,
  METRIC_HTTP_REQUESTS_TOTAL,
  METRIC_MEMORY_USAGE_BYTES,
  METRIC_UPTIME_SECONDS,
} from './metrics.constants';

export const metricsProviders = [
  makeCounterProvider({
    name: METRIC_HTTP_REQUESTS_TOTAL,
    help: 'Total number of HTTP requests handled by the service',
    labelNames: ['method', 'route', 'status_code'],
  }),
  makeCounterProvider({
    name: METRIC_HTTP_ERRORS_TOTAL,
    help: 'Total number of HTTP requests that responded with a 4xx or 5xx',
    labelNames: ['method', 'route', 'status_code'],
  }),
  makeHistogramProvider({
    name: METRIC_HTTP_DURATION_SECONDS,
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  }),
  makeGaugeProvider({
    name: METRIC_HTTP_IN_FLIGHT,
    help: 'Number of HTTP requests currently being processed',
  }),
  makeGaugeProvider({
    name: METRIC_CPU_UTILIZATION,
    help: 'Process CPU utilization as a ratio (0-1) of total CPU capacity',
  }),
  makeGaugeProvider({
    name: METRIC_MEMORY_USAGE_BYTES,
    help: 'Process memory usage in bytes by type',
    labelNames: ['type'],
  }),
  makeGaugeProvider({
    name: METRIC_UPTIME_SECONDS,
    help: 'Process uptime in seconds',
  }),
  makeGaugeProvider({
    name: METRIC_APP_INFO,
    help: 'Static application metadata exposed as labels (always 1)',
    labelNames: ['version', 'node_version'],
  }),
];
