import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { SequelizeModule } from '@nestjs/sequelize';
import { AuthModule } from './auth/auth.module.js';
import { BatchesController } from './batches/batches.controller.js';
import { CatalogController } from './catalog/catalog.controller.js';
import { AppExceptionFilter } from './common/pg-exception.filter.js';
import { connectionOptions } from './database/connection.js';
import { ALL_MODELS } from './database/models/index.js';
import { HealthController } from './health/health.controller.js';
import { ImportsModule } from './imports/imports.module.js';
import { ListingsController } from './listings/listings.controller.js';
import { OrdersController } from './orders/orders.controller.js';
import { OrdersCoreModule } from './orders/orders-core.module.js';
import { OrdersService } from './orders/orders.service.js';
import { PurchasesController } from './purchases/purchases.controller.js';
import { ReportController } from './report/report.controller.js';
import { ReportService } from './report/report.service.js';
import { ReturnsController } from './returns/returns.controller.js';
import { SettingsController } from './settings/settings.controller.js';
import { StockController } from './stock/stock.controller.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    SequelizeModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        ...connectionOptions({ ...process.env, DATABASE_URL: config.getOrThrow<string>('DATABASE_URL') }),
        dialect: 'postgres' as const,
        models: ALL_MODELS,
        // O schema é criado SOMENTE pelas migrations (npm run db:migrate).
        synchronize: false,
        autoLoadModels: false,
      }),
    }),
    AuthModule,
    OrdersCoreModule,
    ImportsModule,
  ],
  controllers: [
    CatalogController,
    StockController,
    PurchasesController,
    ListingsController,
    OrdersController,
    ReportController,
    BatchesController,
    ReturnsController,
    SettingsController,
    HealthController,
  ],
  providers: [OrdersService, ReportService, { provide: APP_FILTER, useClass: AppExceptionFilter }],
})
export class AppModule {}
