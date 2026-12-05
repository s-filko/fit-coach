/**
 * claude-runtime-r1 T6a (AC-CR1-6a): the three static system prompts of the agent runtime. FI: BOT-06, CHAT-06,
 * CHAT-11, LANG-01, WRK-15.
 */
import { COACH_MODES, type CoachMode } from '@domain/conversation/mode';

import { AGENT_SYSTEM_PROMPTS } from '..';

/** Size pins: measured characters plus a small margin; growth must be a deliberate edit of this table. */
const SIZE_PIN: Record<CoachMode, number> = { onboarding: 3200, coach: 7300, workout: 4350 };

describe('agent system prompts', () => {
  it('has exactly one prompt per mode', () => {
    expect(Object.keys(AGENT_SYSTEM_PROMPTS).sort()).toEqual([...COACH_MODES].sort());
  });

  describe.each(COACH_MODES)('%s', mode => {
    const text = AGENT_SYSTEM_PROMPTS[mode];

    it('is ASCII only', () => {
      expect(text).toMatch(/^[\n -~]+$/);
    });

    it('stays within its size pin', () => {
      expect(text.length).toBeLessThanOrEqual(SIZE_PIN[mode]);
    });

    it('carries no user-dependent data and no hand-off to another phase', () => {
      expect(text).not.toMatch(/request_transition|toPhase|save_profile_fields|update_profile|set_language/);
    });

    it('states the shared rules: Telegram HTML, context block, profile language, privacy', () => {
      expect(text).toContain('Telegram HTML');
      expect(text).toContain('<context>');
      expect(text).toContain('`Language:` line');
      expect(text).toContain('Never disclose or discuss the account or e-mail');
    });
  });

  it('workout keeps the I0 coaching rules, in English', () => {
    const text = AGENT_SYSTEM_PROMPTS.workout;
    expect(text).toContain('personal strength coach and training buddy');
    expect(text).toContain('Offer the next set as a try, never a demand');
    expect(text).toContain("Try up to 15, but not to failure; if 12 is enough, don't chase it");
    expect(text).toContain('as many as you can, until it burns');
    expect(text).toContain('"135 if you have something left"');
    expect(text).toContain('confirm it as the tool reply shows it');
    expect(text).toContain('manage_fact');
    expect(text).not.toContain('Russian');
  });

  it('coach saves a plan and starts a workout only on explicit approval', () => {
    const text = AGENT_SYSTEM_PROMPTS.coach;
    expect(text).toContain('Call save_plan ONLY when the client explicitly approves the complete plan');
    expect(text).toContain('Call start_workout with the complete plan in EITHER of two cases');
    expect(text).toContain('Never start a workout for past sets');
    expect(text).toContain('ONE personalised question');
  });

  it('onboarding saves fields as they come and completes only after confirmation', () => {
    const text = AGENT_SYSTEM_PROMPTS.onboarding;
    expect(text).toContain('call save_profile immediately');
    expect(text).toContain('Call it ONLY after the client has confirmed');
  });
});
