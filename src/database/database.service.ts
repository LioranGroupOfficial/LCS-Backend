import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  connectToDatabase,
  disconnectFromDatabase,
  getDatabaseInitializationStatus,
} from './connection';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  connect() {
    return connectToDatabase();
  }

  async isReady(timeoutMs = 2000): Promise<boolean> {
    const probe = (async () => {
      const { client, db } = await this.connect();
      if (!client.isConnected()) return false;
      await db.listCollections();
      return getDatabaseInitializationStatus().status === 'ready';
    })();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        probe.catch(() => false),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await disconnectFromDatabase();
  }
}

