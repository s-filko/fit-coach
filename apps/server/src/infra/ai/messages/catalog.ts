import { en } from './en';
import { ru } from './ru';

/**
 * User-facing message catalog (ADR-0013 §11 `infra/ai/messages/`): the texts the server itself sends to the user,
 * in the profile language.
 */
export type MessageKey = 'empty_reply' | 'context_cleared';

export type Lang = 'en' | 'ru';

/**
 * Catalog language driven by the user's PROFILE language (`users.language_code`); English fallback.
 * Telegram only seeds the profile at creation; `save_profile`'s `language` field changes it afterwards (BR-USER-030).
 */
export function langOf(languageCode: string | null | undefined): Lang {
  return languageCode === 'ru' ? 'ru' : 'en';
}

/** Looks up a message; falls back to English if a key is missing in `ru`. */
export function t(key: MessageKey, lang: Lang): string {
  const dict = lang === 'ru' ? ru : en;
  return dict[key] ?? en[key];
}
