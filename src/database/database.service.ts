import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  connectToDatabase,
  disconnectFromDatabase,
  getLioranDBClient,
} from './connection';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  connect() {
    return connectToDatabase();
  }

  async isReady(timeoutMs = 2000): Promise<boolean> {
    const probe = (async () => {
      const { db } = await this.connect();
      await db.listCollections();
      const client = await getLioranDBClient();
      return client.isConnected();
    })();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        probe,
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } catch {
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await disconnectFromDatabase();
  }
}

