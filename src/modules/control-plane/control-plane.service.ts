import { Injectable } from '@nestjs/common';
import { LioranDBAdminClient } from '../../integrations/liorandb-admin/client';
import type { IManagedDatabase } from '../../database/models/ManagedDatabase';
import type { IHostingNode } from '../../database/models/HostingNode';

@Injectable()
export class ControlPlaneService {
  forInstance(instance: Partial<IManagedDatabase> & { _id: unknown }) {
    return LioranDBAdminClient.forInstanceAsync(instance);
  }

  forNode(node: Partial<IHostingNode> & { _id: unknown }) {
    return LioranDBAdminClient.forNode(node);
  }
}

