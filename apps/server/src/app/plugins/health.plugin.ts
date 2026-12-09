import { FastifyInstance, FastifyPluginOptions } from 'fastify';

/**
 * Health endpoint plugin
 */
export async function healthPlugin(fastify: FastifyInstance, options: FastifyPluginOptions): Promise<void> {
  fastify.get('/health', async () => ({
    status: 'ok',
    version: process.env.APP_VERSION ?? 'local',
    commit: process.env.APP_GIT_SHA ?? 'dev',
    buildTime: process.env.APP_BUILD_TIME ?? null,
    env: process.env.NODE_ENV ?? 'unknown',
    uptime: Math.floor(process.uptime()),
  }));

  // Use options parameter to avoid unused variable warning
  if (options) {
    fastify.log.info('Health plugin registered');
  }
}
