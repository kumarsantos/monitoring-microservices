import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrometheusModule } from '@willsoto/nestjs-prometheus';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { MetricsInterceptor } from './metrics/metrics.interceptor';
import { metricsProviders } from './metrics/metrics.providers';
import { MetricsService } from './metrics/metrics.service';

@Module({
  imports: [
    PrometheusModule.register({
      defaultMetrics: { enabled: true },
      defaultLabels: { app: 'monitoring-service' },
    }),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    ...metricsProviders,
    MetricsService,
    {
      provide: APP_INTERCEPTOR,
      useClass: MetricsInterceptor,
    },
  ],
})
export class AppModule {}
