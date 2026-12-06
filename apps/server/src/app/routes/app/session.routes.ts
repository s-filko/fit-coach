import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

const errorResponse = z.object({ error: z.object({ message: z.string() }) });

async function requireUserId(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
  const userId = req.telegramUserId;
  if (!userId) {
    await reply.code(HTTP_UNAUTHORIZED).send({ error: { message: 'Not authenticated' } });
    return null;
  }
  return userId;
}

async function requireSessionOwnership(
  app: FastifyInstance,
  req: FastifyRequest,
  reply: FastifyReply,
  sessionId: string,
) {
  const userId = await requireUserId(req, reply);
  if (!userId) {
    return null;
  }

  const session = await app.services.trainingService.getSessionDetails(sessionId);
  if (!session) {
    await reply.code(HTTP_NOT_FOUND).send({ error: { message: 'Session not found' } });
    return null;
  }
  if (session.userId !== userId) {
    await reply.code(HTTP_FORBIDDEN).send({ error: { message: 'Access denied' } });
    return null;
  }
  return { userId, session };
}

export async function registerAppSessionRoutes(app: FastifyInstance): Promise<void> {
  // GET /session/active — get active session (in_progress or planning) or null
  app.get(
    '/session/active',
    {
      schema: {
        summary: 'Get active workout session or null',
        security: [{ InitDataAuth: [] }],
        response: { 401: errorResponse },
      },
    },
    async (req, reply) => {
      const userId = await requireUserId(req, reply);
      if (!userId) {
        return;
      }

      const active = await app.services.trainingService.getActiveSession(userId);
      return reply.send({ data: active ?? null });
    },
  );

  // POST /session/start — create a new session in 'planning' status
  app.post(
    '/session/start',
    {
      schema: {
        summary: 'Start a new workout session (planning phase)',
        security: [{ InitDataAuth: [] }],
        response: { 401: errorResponse, 409: errorResponse },
      },
    },
    async (req, reply) => {
      const userId = await requireUserId(req, reply);
      if (!userId) {
        return;
      }

      try {
        const session = await app.services.trainingService.startSession(userId, {
          status: 'planning',
        });
        return reply.send({ data: session });
      } catch (err) {
        if (err instanceof Error && err.message.includes('already have an active session')) {
          return reply.code(HTTP_CONFLICT).send({ error: { message: err.message } });
        }
        throw err;
      }
    },
  );

  // POST /session/:id/begin — transition from 'planning' to 'in_progress'
  app.post(
    '/session/:id/begin',
    {
      schema: {
        summary: 'Begin workout (planning → in_progress)',
        security: [{ InitDataAuth: [] }],
        params: z.object({ id: z.string().uuid() }),
        response: { 401: errorResponse, 403: errorResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const result = await requireSessionOwnership(app, req, reply, id);
      if (!result) {
        return;
      }

      const updated = await app.services.trainingService.beginSession(id);
      return reply.send({ data: updated });
    },
  );

  // PATCH /session/:id/plan — update session plan after user edits
  app.patch(
    '/session/:id/plan',
    {
      schema: {
        summary: 'Update session plan exercises (reorder, delete)',
        security: [{ InitDataAuth: [] }],
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          exercises: z.array(
            z.object({
              exerciseId: z.string(),
              exerciseName: z.string().optional(),
              targetSets: z.number(),
              targetReps: z.string(),
              targetWeight: z.number().optional(),
              restSeconds: z.number(),
              notes: z.string().optional(),
            }),
          ),
        }),
        response: { 401: errorResponse, 403: errorResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const result = await requireSessionOwnership(app, req, reply, id);
      if (!result) {
        return;
      }

      const body = req.body as {
        exercises: Array<{
          exerciseId: string;
          exerciseName?: string;
          targetSets: number;
          targetReps: string;
          targetWeight?: number;
          restSeconds: number;
          notes?: string;
        }>;
      };
      const updated = await app.services.trainingService.updateSessionPlan(id, body.exercises);
      return reply.send({ data: updated });
    },
  );
}
