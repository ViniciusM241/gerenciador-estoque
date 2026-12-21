import { Module } from '@nestjs/common';
import { OrdersCoreModule } from '../orders/orders-core.module.js';
import { ImportsController } from './imports.controller.js';
import { ImportService } from './import.service.js';

@Module({
  imports: [OrdersCoreModule],
  controllers: [ImportsController],
  providers: [ImportService],
  exports: [ImportService],
})
export class ImportsModule {}
