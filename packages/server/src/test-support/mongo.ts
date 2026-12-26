import { MongoMemoryServer } from 'mongodb-memory-server';

export interface TestMongo {
  uri: string;
  stop(): Promise<void>;
}

/**
 * Starts a throwaway MongoDB for integration tests (mongodb-memory-server).
 * On first use it downloads a MongoDB binary. To use an installed mongod instead,
 * set MONGOMS_SYSTEM_BINARY to its path.
 */
export async function startTestMongo(databaseName = 'rayza_test'): Promise<TestMongo> {
  const server = await MongoMemoryServer.create();
  return {
    uri: `${server.getUri()}${databaseName}`,
    stop: async () => {
      await server.stop();
    },
  };
}
