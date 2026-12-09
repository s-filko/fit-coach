import { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import { type ConversationErrorCode, HTTP_STATUS_BY_CODE } from '@domain/conversation/ports';

import { errorCodeOf } from './route-error';
import { resolveTelegramUser, telegramIdField } from './telegram-user';

const chatMessageBody = z
  .strictObject({
    telegramId: telegramIdField,
    message: z.string().min(1).describe('User message'),
  })
  .describe('Chat message payload');

const senderBody = z.strictObject({ telegramId: telegramIdField }).describe('Sender payload');

/** INV-LLM-006: a failed bot chat call answers with the typed code only, never the exception's message. */
const errorResponses = {
  400: z.object({ error: z.object({ message: z.string() }) }),
  401: z.object({ error: z.object({ message: z.string() }) }),
  403: z.object({ error: z.object({ message: z.string() }) }),
  404: z.object({ error: z.object({ code: z.literal('USER_NOT_FOUND') }) }),
  409: z.object({ error: z.object({ code: z.literal('THREAD_BUSY') }) }),
  429: z.object({ error: z.object({ code: z.literal('LIMIT_REACHED') }) }),
  500: z.object({ error: z.object({ code: z.literal('CORE_ERROR') }) }),
  503: z.object({ error: z.object({ code: z.literal('LLM_UNAVAILABLE') }) }),
};

function sendRunError(reply: FastifyReply, error: unknown): FastifyReply {
  const code = errorCodeOf<ConversationErrorCode>(error, HTTP_STATUS_BY_CODE) ?? 'CORE_ERROR';
  return reply.code(HTTP_STATUS_BY_CODE[code]).send({ error: { code } });
}

export async function registerChatRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/chat/clear-context',
    {
      schema: {
        summary: 'Close the conversation session of a user without a note',
        body: senderBody,
        security: [{ ApiKeyAuth: [] }],
        response: {
          200: z.object({ data: z.object({ ok: z.boolean() }) }),
          ...errorResponses,
        },
      },
    },
    async (req, reply) => {
      try {
        const userId = await resolveTelegramUser(app, (req.body as z.infer<typeof senderBody>).telegramId);
        await app.services.conversationRun.clearContext(userId);
        req.log.info({ userId }, 'Context cleared');
        return reply.send({ data: { ok: true } });
      } catch (error) {
        req.log.error({ err: error }, 'clear-context failed');
        return sendRunError(reply, error);
      }
    },
  );

  app.post(
    '/chat/compact',
    {
      schema: {
        summary: 'Close the conversation session of a user with an episode note (manual compaction)',
        body: senderBody,
        security: [{ ApiKeyAuth: [] }],
        response: {
          200: z.object({ data: z.object({ outcome: z.enum(['compacted', 'nothing_to_compact']) }) }),
          ...errorResponses,
        },
      },
    },
    async (req, reply) => {
      try {
        const userId = await resolveTelegramUser(app, (req.body as z.infer<typeof senderBody>).telegramId);
        const outcome = await app.services.conversationRun.compact(userId);
        req.log.info({ userId, outcome }, 'Manual compaction requested');
        return reply.send({ data: { outcome } });
      } catch (error) {
        req.log.error({ err: error }, 'compact failed');
        return sendRunError(reply, error);
      }
    },
  );

  app.post(
    '/chat',
    {
      schema: {
        summary: 'Send chat message to AI',
        body: chatMessageBody,
        security: [{ ApiKeyAuth: [] }],
        response: {
          200: z.object({
            data: z.object({
              content: z.string(),
              timestamp: z.string(),
            }),
          }),
          ...errorResponses,
        },
      },
    },
    async (req, reply) => {
      try {
        const { telegramId, message } = req.body as z.infer<typeof chatMessageBody>;
        const userId = await resolveTelegramUser(app, telegramId);
        const result = await app.services.conversationRun.run({ userId, text: message });

        return reply.send({
          data: {
            content: result.text,
            timestamp: new Date().toISOString(),
          },
        });
      } catch (error) {
        req.log.error({ err: error }, 'Chat processing failed');
        return sendRunError(reply, error);
      }
    },
  );
}
