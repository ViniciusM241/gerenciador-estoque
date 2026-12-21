import { Module } from '@nestjs/common';
import { OrderEngine } from './order-engine.service.js';

@Module({ providers: [OrderEngine], exports: [OrderEngine] })
export class OrdersCoreModule {}
