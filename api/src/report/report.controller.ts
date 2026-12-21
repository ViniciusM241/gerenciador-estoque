import { Controller, Get } from '@nestjs/common';
import { ReportService } from './report.service.js';

@Controller('report')
export class ReportController {
  constructor(private readonly report: ReportService) {}

  @Get()
  build() {
    return this.report.build();
  }
}
