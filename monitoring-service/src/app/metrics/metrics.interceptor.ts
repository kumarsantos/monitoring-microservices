import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Counter, Gauge, Histogram } from 'prom-client';
import { Observable, finalize, tap } from 'rxjs';
import {
  METRIC_HTTP_DURATION_SECONDS,
  METRIC_HTTP_ERRORS_TOTAL,
  METRIC_HTTP_IN_FLIGHT,
  METRIC_HTTP_REQUESTS_TOTAL,
} from './metrics.constants';

@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(
    @InjectMetric(METRIC_HTTP_REQUESTS_TOTAL)
    private readonly requests: Counter<string>,
    @InjectMetric(METRIC_HTTP_ERRORS_TOTAL)
    private readonly errors: Counter<string>,
    @InjectMetric(METRIC_HTTP_DURATION_SECONDS)
    private readonly duration: Histogram<string>,
    @InjectMetric(METRIC_HTTP_IN_FLIGHT)
    private readonly inFlight: Gauge<string>,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest();
    const response = http.getResponse();

    if (!request || !response) {
      return next.handle();
    }

    const path: string = request.path ?? request.originalUrl ?? '';
    if (path === '/api/metrics' || path.endsWith('/metrics')) {
      return next.handle();
    }

    const method: string = request.method ?? 'UNKNOWN';
    const route = this.resolveRoute(context) ?? path;
    const start = process.hrtime.bigint();
    let failed = false;

    this.inFlight.inc();

    return next.handle().pipe(
      tap({
        error: () => {
          failed = true;
        },
      }),
      finalize(() => {
        this.inFlight.dec();

        const durationSeconds = Number(process.hrtime.bigint() - start) / 1e9;
        const statusCode =
          failed && response.statusCode < 400 ? 500 : response.statusCode;
        const labels = {
          method,
          route,
          status_code: String(statusCode ?? 0),
        };

        this.requests.inc(labels);
        this.duration.observe(labels, durationSeconds);

        if (Number(statusCode) >= 400) {
          this.errors.inc(labels);
        }
      }),
    );
  }

  private resolveRoute(context: ExecutionContext): string | undefined {
    const controllerPath = Reflect.getMetadata('path', context.getClass()) as
      | string
      | undefined;
    const handlerPath = Reflect.getMetadata('path', context.getHandler()) as
      | string
      | undefined;

    if (controllerPath === undefined && handlerPath === undefined) {
      return undefined;
    }

    const segments = [controllerPath, handlerPath].filter(
      (segment): segment is string => Boolean(segment),
    );

    return `/${segments.join('/')}`.replace(/\/{2,}/g, '/');
  }
}
