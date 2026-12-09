import { flagValue } from '@evals/lib/cli-args';

describe('AC-CR1-10a — flagValue (shared CLI flag reader)', () => {
  it('returns the value after the flag', () => {
    expect(flagValue(['node', 'x', '--db', 'fitcoach_live_test'], '--db')).toBe('fitcoach_live_test');
  });

  it('returns undefined when the flag is absent', () => {
    expect(flagValue(['node', 'x', '--smoke'], '--db')).toBeUndefined();
  });

  it('throws when the flag is the last argument', () => {
    expect(() => flagValue(['node', 'x', '--db'], '--db')).toThrow('--db needs a value');
  });

  it('throws when another flag follows instead of a value', () => {
    expect(() => flagValue(['node', 'x', '--report', '--dry-run'], '--report')).toThrow('--report needs a value');
  });
});
