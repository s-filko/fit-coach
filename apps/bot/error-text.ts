/**
 * Localized error texts per conversation error code (AC-1354, D-F). The
 * server's route (`chat.routes.ts`, ADR-0013 §6) now returns
 * `{ error: { code } }` for a failed `/chat` call; this maps that code to a
 * user-facing message the bot can actually send.
 *
 * Deliberately duplicated, not imported, from the server's message catalog
 * (`infra/ai/messages/catalog.ts`) — `apps/bot` is a separate CommonJS
 * package with its own `package.json`/`tsconfig.json` and no path alias into
 * the server, so an import would not compile (D-F). The language rule is
 * mirrored exactly: `languageCode === 'ru'` selects ru, everything else
 * (including `undefined`/unset) falls back to en — same as the server's
 * `langOf`.
 *
 * BUG-036 + owner language rule (R3): callers pass the user's PROFILE
 * language (cached from `/api/bot/user`'s `data.languageCode` — see
 * `handlers.ts`), never `msg.from.language_code` directly. This function
 * itself stays source-agnostic; it only maps whatever string it is given.
 */

export type ConversationErrorCode = 'LLM_UNAVAILABLE' | 'LIMIT_REACHED' | 'THREAD_BUSY' | 'USER_NOT_FOUND' | 'CORE_ERROR';

interface Bilingual {
    en: string;
    ru: string;
}

const TEXTS: Record<ConversationErrorCode, Bilingual> = {
    LLM_UNAVAILABLE: {
        en: 'The AI coach is temporarily unavailable. Please try again in a minute.',
        ru: 'ИИ-тренер временно недоступен. Пожалуйста, попробуй ещё раз через минуту.',
    },
    // The server's 429: the coach's model subscription hit its usage limit (claude-runtime-r1 T8a).
    LIMIT_REACHED: {
        en: 'The AI coach has reached its usage limit for now. Please try again later.',
        ru: 'ИИ-тренер исчерпал лимит использования на сейчас. Пожалуйста, попробуй позже.',
    },
    THREAD_BUSY: {
        en: "You already have a message being processed. Please wait for that reply before sending another.",
        ru: 'Твоё предыдущее сообщение ещё обрабатывается. Пожалуйста, дождись ответа перед тем, как отправить новое.',
    },
    // The handler clears its cached sender on the 404 that carries this code, so a resend re-registers.
    USER_NOT_FOUND: {
        en: 'Something got out of sync on my side. Please send your message again.',
        ru: 'Что-то рассинхронизировалось на моей стороне. Пожалуйста, отправь сообщение ещё раз.',
    },
    CORE_ERROR: {
        en: 'Something went wrong on our side. Please try again in a minute.',
        ru: 'Что-то пошло не так на нашей стороне. Пожалуйста, попробуй ещё раз через минуту.',
    },
};

/** Generic fallback for an unknown or absent code — distinct from every code above. */
const FALLBACK: Bilingual = {
    en: 'Sorry, an unexpected error occurred. Please try again in a minute.',
    ru: 'Извини, произошла непредвиденная ошибка. Пожалуйста, попробуй ещё раз через минуту.',
};

function isKnownCode(code: string): code is ConversationErrorCode {
    return code in TEXTS;
}

export function errorTextFor(code: string | undefined, languageCode: string | undefined): string {
    const lang: 'en' | 'ru' = languageCode === 'ru' ? 'ru' : 'en';
    const bilingual = code !== undefined && isKnownCode(code) ? TEXTS[code] : FALLBACK;
    return bilingual[lang];
}
