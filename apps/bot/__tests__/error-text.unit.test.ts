import { errorTextFor } from '../error-text';

// LIMIT_REACHED (claude-runtime-r1 T8b, FI-BOT-09): the server's 429 when the subscription limit stops a turn.
const CODES = ['LLM_UNAVAILABLE', 'THREAD_BUSY', 'USER_NOT_FOUND', 'CORE_ERROR', 'LIMIT_REACHED'] as const;

describe('errorTextFor (AC-1354, D-F)', () => {
    it.each(CODES)('AC-1354: %s — ru returns the ru string, en/undefined/other returns the en string', (code) => {
        const ru = errorTextFor(code, 'ru');
        const enExplicit = errorTextFor(code, 'en');
        const enUndefined = errorTextFor(code, undefined);
        const enOther = errorTextFor(code, 'de');

        expect(ru).not.toBe(enExplicit);
        expect(enExplicit).toBe(enUndefined);
        expect(enExplicit).toBe(enOther);
    });

    it('AC-1354: an unknown or absent code returns the generic fallback in the right language', () => {
        const ruFallback = errorTextFor(undefined, 'ru');
        const enFallback = errorTextFor('SOMETHING_UNKNOWN', 'en');
        const ruFallbackForUnknownCode = errorTextFor('SOMETHING_ELSE_UNKNOWN', 'ru');

        expect(ruFallback).toBe(ruFallbackForUnknownCode);
        expect(enFallback).not.toBe(ruFallback);
    });

    it('AC-1354: no two codes share a string — including the generic fallback, in either language', () => {
        const allCodes = [...CODES, undefined] as const;
        const ruTexts = allCodes.map((code) => errorTextFor(code, 'ru'));
        const enTexts = allCodes.map((code) => errorTextFor(code, 'en'));

        expect(new Set(ruTexts).size).toBe(ruTexts.length);
        expect(new Set(enTexts).size).toBe(enTexts.length);
    });

    it('T8b: LIMIT_REACHED has its own ru and en text, distinct from the generic error and from LLM_UNAVAILABLE', () => {
        for (const lang of ['ru', 'en'] as const) {
            const limit = errorTextFor('LIMIT_REACHED', lang);
            expect(limit).not.toBe(errorTextFor(undefined, lang));
            expect(limit).not.toBe(errorTextFor('CORE_ERROR', lang));
            expect(limit).not.toBe(errorTextFor('LLM_UNAVAILABLE', lang));
        }
        expect(errorTextFor('LIMIT_REACHED', 'ru')).not.toBe(errorTextFor('LIMIT_REACHED', 'en'));
        // The ru text is Russian, the en text is not.
        expect(errorTextFor('LIMIT_REACHED', 'ru')).toMatch(/[а-яё]/i);
        expect(errorTextFor('LIMIT_REACHED', 'en')).not.toMatch(/[а-яё]/i);
    });
});
