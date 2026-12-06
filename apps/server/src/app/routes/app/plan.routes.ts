import { FastifyInstance } from 'fastify';
import { z } from 'zod';

const HTTP_UNAUTHORIZED = 401;

const errorResponse = z.object({ error: z.object({ message: z.string() }) });

export async function registerAppPlanRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/plan',
    {
      schema: {
        summary: 'Get active workout plan or null',
        security: [{ InitDataAuth: [] }],
        response: { 401: errorResponse },
      },
    },
    async (req, reply) => {
      const userId = req.telegramUserId;
      if (!userId) {
        return reply.code(HTTP_UNAUTHORIZED).send({ error: { message: 'Not authenticated' } });
      }

      const plan = await app.services.trainingService.getActivePlan(userId);
      return reply.send({ data: plan ?? null });
    },
  );
}
