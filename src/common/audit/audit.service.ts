import { Injectable } from '@nestjs/common';
import { createAuditLog } from './index';

@Injectable()
export class AuditService {
  create(params: Parameters<typeof createAuditLog>[0]) {
    return createAuditLog(params);
  }
}

