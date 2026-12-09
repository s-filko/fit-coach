import { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { UserNotFoundError } from '@domain/conversation/ports';

/**
 * The bot names the sender by its Telegram user id (`msg.from.id`), never by an internal id (claude-runtime-r1 T8b,
 * D10). Bot route bodies are strict objects, so a body still carrying `userId` is rejected.
 */
export const telegramIdField = z.number().int().positive().describe('Telegram user id of the sender (from.id)');

/**
 * The internal id of the user registered under the Telegram account; `UserNotFoundError` (404 `USER_NOT_FOUND`) when
 * there is none.
 */
export async function resolveTelegramUser(app: FastifyInstance, telegramId: number): Promise<string> {
  const user = await app.services.userService.findByProvider('telegram', String(telegramId));
  if (!user) {
    throw new UserNotFoundError(`telegram:${telegramId}`);
  }
  return user.id;
}
