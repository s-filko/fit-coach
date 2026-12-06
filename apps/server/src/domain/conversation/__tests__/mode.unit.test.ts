/**
 * claude-runtime-r1 T8a (AC-CR1-8a): the coach mode of a turn is derived from the user's state on every turn —
 * an unfinished registration → onboarding; otherwise a workout in progress → workout; otherwise coach. Pure.
 */
import { COACH_MODES, deriveMode } from '../mode';

describe('AC-CR1-8a — deriveMode', () => {
  it('a user who still needs registration is in onboarding', () => {
    expect(deriveMode({ needsRegistration: true, workoutInProgress: false })).toBe('onboarding');
  });

  it('registration comes first: an unregistered user with a workout in progress is still in onboarding', () => {
    expect(deriveMode({ needsRegistration: true, workoutInProgress: true })).toBe('onboarding');
  });

  it('a registered user with a workout in progress is in workout', () => {
    expect(deriveMode({ needsRegistration: false, workoutInProgress: true })).toBe('workout');
  });

  it('a registered user without a workout in progress is in coach', () => {
    expect(deriveMode({ needsRegistration: false, workoutInProgress: false })).toBe('coach');
  });

  it('every derived mode is one of COACH_MODES', () => {
    const all = [true, false].flatMap(needsRegistration =>
      [true, false].map(workoutInProgress => deriveMode({ needsRegistration, workoutInProgress })),
    );
    expect(new Set(all)).toEqual(new Set(COACH_MODES));
  });
});
