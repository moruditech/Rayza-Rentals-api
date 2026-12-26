import { startServer } from './app/server.js';

/** Process entry point: `node packages/server/dist/main.js`. */
async function main(): Promise<void> {
  const running = await startServer({ env: process.env });
  const { logger } = running.composition.platform;

  const stop = (reason: string, exitCode: number): void => {
    void running.shutdown.run(reason).then(({ clean }) => {
      process.exit(clean ? exitCode : 1);
    });
  };

  process.once('SIGTERM', () => stop('SIGTERM', 0));
  process.once('SIGINT', () => stop('SIGINT', 0));

  // An uncaught exception leaves the process in an unknown state: shut down cleanly and let Render restart it.
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception', { error });
    stop('uncaughtException', 1);
  });
  // A rejected promise nobody awaited is logged. Express 5 forwards route errors, so these come from background work.
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', { error: reason });
  });
}

main().catch((error: unknown) => {
  // Only a failure to bind the port can reach here. Nothing else stops startup (D-23).
  process.stderr.write(
    `Failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
