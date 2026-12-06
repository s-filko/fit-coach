import { type Lang, langOf, type MessageKey, t } from '../index';

/**
 * The keys the agent runtime sends to the user (claude-runtime-r1 T13a: the graph's tool-executor and training-loader
 * keys left with the graph).
 */
const LIVE_KEYS: MessageKey[] = ['empty_reply', 'context_cleared'];

describe('message catalog (refactor-p3-tool-executor Task 3)', () => {
  it('langOf maps ru → ru and everything else → en', () => {
    expect(langOf('ru')).toBe('ru');
    expect(langOf('en')).toBe('en');
    expect(langOf('de')).toBe('en');
    expect(langOf(null)).toBe('en');
    expect(langOf(undefined)).toBe('en');
  });

  it('has every key the runtime sends in both languages, and the two differ', () => {
    for (const key of LIVE_KEYS) {
      for (const lang of ['en', 'ru'] as Lang[]) {
        expect(typeof t(key, lang)).toBe('string');
        expect(t(key, lang).length).toBeGreaterThan(0);
      }
      expect(t(key, 'ru')).not.toBe(t(key, 'en'));
    }
  });

  it(
    'AC-SI-3 (BUG-036 + owner language rule, R3): langOf is driven by the profile language alone — ' +
      'never by what the user happens to write, and never by a raw Telegram code once the profile diverges from it',
    () => {
      // Once the profile says 'ru' — e.g. after a language change — the catalog is Russian, full stop, even if some
      // other per-request signal (like a raw Telegram language_code) still says 'en'. langOf only ever sees the
      // profile value; there is nothing else to read.
      expect(langOf('ru')).toBe('ru');
      expect(t('empty_reply', langOf('ru'))).toBe(
        'Не получилось придумать ответ. Отправь сообщение ещё раз, пожалуйста.',
      );
      expect(t('context_cleared', langOf('ru'))).toBe('Контекст диалога очищен.');
    },
  );
});
