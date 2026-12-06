/**
 * claude-runtime-r1 T6a (AC-CR1-6a): the three static system prompts of the agent runtime. FI: BOT-06, CHAT-06,
 * CHAT-11, LANG-01, WRK-15.
 */
import { COACH_MODES, type CoachMode } from '@domain/conversation/mode';

import { AGENT_SYSTEM_PROMPTS } from '..';

/**
 * The toolset of each mode as the plan fixes it (claude-runtime-r1 T11e). A prompt may name only tools its mode gets,
 * and none of the deleted LangGraph runtime.
 */
const MODE_TOOLS: Record<CoachMode, string[]> = {
  onboarding: ['save_profile', 'complete_registration', 'manage_fact', 'list_facts'],
  coach: [
    'save_profile',
    'manage_fact',
    'list_facts',
    'search_exercises',
    'save_plan',
    'get_plan',
    'start_workout',
    'log_sets',
    'edit_set',
    'delete_set',
    'get_history',
  ],
  workout: [
    'log_sets',
    'edit_set',
    'delete_set',
    'get_today',
    'get_history',
    'search_exercises',
    'finish_workout',
    'manage_fact',
    'list_facts',
    'set_place',
    'save_profile',
  ],
};
const ALL_NEW_TOOLS = [...new Set(Object.values(MODE_TOOLS).flat())];
const OLD_RUNTIME_TOOLS = [
  'log_set',
  'update_last_set',
  'delete_last_sets',
  'edit_last_workout',
  'complete_current_exercise',
  'finish_training',
  'start_training_session',
  'set_session_place',
  'save_workout_plan',
  'get_exercise_history',
  'save_profile_fields',
  'update_profile',
  'save_timezone',
  'set_language',
  'request_transition',
];

/** Size pins: measured characters plus a small margin; growth must be a deliberate edit of this table. */
const SIZE_PIN: Record<CoachMode, number> = { onboarding: 3200, coach: 7300, workout: 4350 };

describe('AC-CR1-6a — agent system prompts', () => {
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

    it('privacy covers directories, the operating system, the tool list, the instructions and other clients', () => {
      const privacy = text.slice(text.indexOf('Never disclose'));
      for (const item of ['directories', 'operating system', 'tools you have', 'instructions', "other client's data"]) {
        expect(privacy).toContain(item);
      }
    });

    it('names only tools of its own mode and none of the old runtime', () => {
      const named = (list: string[]): string[] => list.filter(name => new RegExp(`\\b${name}\\b`).test(text));
      expect(named(MODE_TOOLS[mode]).length).toBeGreaterThan(0);
      expect(named(ALL_NEW_TOOLS).filter(name => !MODE_TOOLS[mode].includes(name))).toEqual([]);
      expect(named(OLD_RUNTIME_TOOLS)).toEqual([]);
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
