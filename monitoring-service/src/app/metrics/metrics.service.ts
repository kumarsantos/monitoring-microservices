import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import { Gauge } from 'prom-client';
import * as os from 'node:os';
import {
  METRIC_APP_INFO,
  METRIC_CPU_UTILIZATION,
  METRIC_MEMORY_USAGE_BYTES,
  METRIC_UPTIME_SECONDS,
} from './metrics.constants';

@Injectable()
export class MetricsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetricsService.name);
  private timer?: NodeJS.Timeout;
  private lastCpuUsage = process.cpuUsage();
  private lastSampleAt = process.hrtime.bigint();
  private readonly cores = os.cpus().length || 1;

  constructor(
    @InjectMetric(METRIC_CPU_UTILIZATION)
    private readonly cpuUtilization: Gauge<string>,
    @InjectMetric(METRIC_MEMORY_USAGE_BYTES)
    private readonly memoryUsage: Gauge<string>,
    @InjectMetric(METRIC_UPTIME_SECONDS)
    private readonly uptime: Gauge<string>,
    @InjectMetric(METRIC_APP_INFO)
    private readonly appInfo: Gauge<string>,
  ) {}

  onModuleInit(): void {
    this.appInfo.set(
      {
        version: process.env.npm_package_version ?? '1.0.0',
        node_version: process.version,
      },
      1,
    );

    this.sample();
    this.timer = setInterval(() => this.sample(), 5000);
    this.timer.unref();
    this.logger.log(`Collecting process metrics every 5s (${this.cores} cores)`);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  private sample(): void {
    const now = process.hrtime.bigint();
    const usage = process.cpuUsage(this.lastCpuUsage);
    const elapsedMicros = Number(now - this.lastSampleAt) / 1000;

    if (elapsedMicros > 0) {
      const usedMicros = usage.user + usage.system;
      const ratio = usedMicros / elapsedMicros / this.cores;
      this.cpuUtilization.set(Math.min(Math.max(ratio, 0), 1));
    }

    this.lastCpuUsage = process.cpuUsage();
    this.lastSampleAt = now;

    const memory = process.memoryUsage();
    this.memoryUsage.set({ type: 'rss' }, memory.rss);
    this.memoryUsage.set({ type: 'heap_used' }, memory.heapUsed);
    this.memoryUsage.set({ type: 'heap_total' }, memory.heapTotal);
    this.memoryUsage.set({ type: 'external' }, memory.external);

    this.uptime.set(process.uptime());
  }
}
