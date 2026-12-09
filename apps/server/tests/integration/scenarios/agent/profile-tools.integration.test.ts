/**
 * claude-runtime-r1 T11a (AC-CR1-11a): `save_profile` and `complete_registration` called handler-by-handler over the
 * real test database. `save_profile` merges the old save_profile_fields / update_profile / save_timezone /
 * set_language: every field is validated, invalid ones are reported with a hint and not stored, valid ones are
 * stored. `complete_registration` takes no arguments (no `toPhase`: the mode is derived from the profile).
 * FI: ONB-01..05, CHAT-02, LANG-02, LANG-03.
 */
import { randomUUID } from 'crypto';

import { FIELD_HINTS, REQUIRED_FIELDS } from '@domain/user/services/registration.validation';
import { UserService } from '@domain/user/services/user.service';

import { completeRegistrationOp, saveProfileOp } from '@infra/agent/ops/profile.op';
import { buildProfileTools } from '@infra/agent/tools/profile-tools';
import { DrizzleUserRepository } from '@infra/db/repositories/user.repository';

import { callTool, schemaText } from '../../../helpers/mcp-tools';
import { createTestUserData } from '../../../shared/test-factories';

describe('profile tools (AC-CR1-11a)', () => {
  const userRepo = new DrizzleUserRepository();
  const userService = new UserService(userRepo);
  const deps = { userService };

  const COMPLETE_PROFILE = {
    age: 34,
    gender: 'male',
    height: 182,
    weight: 81.5,
    fitnessLevel: 'intermediate',
    fitnessGoal: 'Build strength for mountain hiking',
  } as const;

  const newUser = async (label: string) => {
    const user = await userRepo.create(createTestUserData({ username: `profile_${label}_${Date.now()}` }));
    const tools = buildProfileTools({ userId: user.id, deps });
    return {
      userId: user.id,
      call: (name: string, args: Record<string, unknown>) => callTool(tools, name, args),
      read: async () => {
        const row = await userService.getUser(user.id);
        if (!row) {
          throw new Error(`user ${user.id} vanished`);
        }
        return row;
      },
    };
  };

  describe('tool surface', () => {
    it('builds exactly save_profile and complete_registration, and no schema takes a user id or a phase', () => {
      const tools = buildProfileTools({ userId: 'u', deps });
      expect(tools.map(t => t.name).sort()).toEqual(['complete_registration', 'save_profile']);
      for (const t of tools) {
        expect(schemaText(tools, t.name)).not.toMatch(/"(userId|user_id|sessionId|toPhase)"/);
      }
    });

    it('the language field says it changes the reply language when the user asks for it (LANG-02)', () => {
      const tools = buildProfileTools({ userId: 'u', deps });
      const jsonSchema = JSON.parse(schemaText(tools, 'save_profile')) as {
        properties: Record<string, { description?: string }>;
      };
      const description = jsonSchema.properties.language?.description ?? '';
      expect(description).toMatch(/reply/i);
      expect(description).toMatch(/language/i);
      expect(description).toMatch(/\bask/i);
    });

    it('REQUIRED_FIELDS lives in registration.validation and lists the six onboarding fields', () => {
      expect([...REQUIRED_FIELDS].sort()).toEqual(
        ['age', 'fitnessGoal', 'fitnessLevel', 'gender', 'height', 'weight'].sort(),
      );
    });
  });

  describe('save_profile', () => {
    it('stores fields given across several calls, one message at a time, and leaves registration open (ONB-03)', async () => {
      const u = await newUser('incremental');

      const first = await u.call('save_profile', { age: 34, gender: 'male' });
      const second = await u.call('save_profile', { height: 182, weight: 81.5 });
      const third = await u.call('save_profile', {
        fitnessLevel: 'intermediate',
        fitnessGoal: 'Build strength for mountain hiking',
      });

      expect([first.isError, second.isError, third.isError]).toEqual([false, false, false]);
      expect(second.text).toContain('182');
      expect(second.text).toContain('81.5');
      const row = await u.read();
      expect(row).toMatchObject({ ...COMPLETE_PROFILE, profileStatus: 'registration' });
    });

    it('stores the valid fields of a call and reports each invalid one with its hint (ONB-02)', async () => {
      const u = await newUser('mixed');

      const result = await u.call('save_profile', { age: 7, height: 182, weight: 500 });

      expect(result.isError).toBe(true);
      expect(result.text).toContain(FIELD_HINTS.age);
      expect(result.text).toContain(FIELD_HINTS.weight);
      expect(result.text).toContain('182');
      const row = await u.read();
      expect(row.height).toBe(182);
      expect(row.age ?? null).toBeNull();
      expect(row.weight ?? null).toBeNull();
    });

    it.each([
      ['age', 10, 10],
      ['age', 120, 120],
      ['age', 34.6, 35],
      ['height', 100, 100],
      ['height', 250, 250],
      ['weight', 20, 20],
      ['weight', 300, 300],
    ])('accepts %s = %p at or inside the range and stores %p', async (field, value, stored) => {
      const u = await newUser(`ok_${field}`);

      const result = await u.call('save_profile', { [field]: value });

      expect(result.isError).toBe(false);
      expect((await u.read())[field as 'age' | 'height' | 'weight']).toBe(stored);
    });

    it.each([
      ['age', 9.6],
      ['age', 121],
      ['height', 99],
      ['height', 251],
      ['weight', 19.9],
      ['weight', 300.1],
    ] as const)('rejects %s = %p just outside the range: not stored, hint returned', async (field, value) => {
      const u = await newUser(`bad_${field}`);

      const result = await u.call('save_profile', { [field]: value });

      expect(result.isError).toBe(true);
      expect(result.text).toContain(FIELD_HINTS[field]);
      expect((await u.read())[field] ?? null).toBeNull();
    });

    it('trims the goal and rejects a goal over 100 characters', async () => {
      const u = await newUser('goal');

      const ok = await u.call('save_profile', { fitnessGoal: '  Run a half marathon under two hours  ' });
      expect(ok.isError).toBe(false);
      expect((await u.read()).fitnessGoal).toBe('Run a half marathon under two hours');

      const tooLong = await u.call('save_profile', { fitnessGoal: 'x'.repeat(101) });
      expect(tooLong.isError).toBe(true);
      expect(tooLong.text).toContain(FIELD_HINTS.fitnessGoal);
      expect((await u.read()).fitnessGoal).toBe('Run a half marathon under two hours');
    });

    it('refuses a gender outside male/female and an unknown fitness level, storing nothing', async () => {
      const u = await newUser('enums');

      const gender = await u.call('save_profile', { gender: 'other' });
      const level = await u.call('save_profile', { fitnessLevel: 'expert' });

      expect(gender.isError).toBe(true);
      expect(level.isError).toBe(true);
      const row = await u.read();
      expect(row.gender ?? null).toBeNull();
      expect(row.fitnessLevel ?? null).toBeNull();
    });

    it('a call with no field is an error and changes nothing', async () => {
      const u = await newUser('empty');
      const before = await u.read();

      const result = await u.call('save_profile', {});

      expect(result.isError).toBe(true);
      expect(await u.read()).toEqual(before);
    });

    it('stores a trimmed first name; a blank one is not stored', async () => {
      const u = await newUser('name');

      expect((await u.call('save_profile', { firstName: '  Alex  ' })).isError).toBe(false);
      expect((await u.read()).firstName).toBe('Alex');

      expect((await u.call('save_profile', { firstName: '   ' })).isError).toBe(true);
      expect((await u.read()).firstName).toBe('Alex');
    });

    it('stores a valid IANA timezone and refuses an invalid one, keeping the stored value (LANG-03)', async () => {
      const u = await newUser('tz');

      const ok = await u.call('save_profile', { timezone: 'Europe/Berlin' });
      expect(ok.isError).toBe(false);
      expect(ok.text).toContain('Europe/Berlin');
      expect((await u.read()).timezone).toBe('Europe/Berlin');

      const bad = await u.call('save_profile', { timezone: 'Mars/Olympus_Mons', weight: 79 });
      expect(bad.isError).toBe(true);
      expect(bad.text).toContain('Mars/Olympus_Mons');
      expect(bad.text).toContain('IANA');
      const row = await u.read();
      expect(row.timezone).toBe('Europe/Berlin');
      expect(row.weight).toBe(79); // the valid field of the same call is stored
    });

    it('switches the profile language between ru and en (LANG-02) and refuses any other language', async () => {
      const u = await newUser('lang');
      expect((await u.read()).languageCode).toBe('en');

      const ru = await u.call('save_profile', { language: 'ru' });
      expect(ru.isError).toBe(false);
      expect((await u.read()).languageCode).toBe('ru');

      expect((await u.call('save_profile', { language: 'en' })).isError).toBe(false);
      expect((await u.read()).languageCode).toBe('en');

      const de = await u.call('save_profile', { language: 'de' });
      expect(de.isError).toBe(true);
      expect((await u.read()).languageCode).toBe('en');
    });

    it('edits a registered profile in chat with the same validation, keeping registration complete (CHAT-02)', async () => {
      const u = await newUser('chat_edit');
      await u.call('save_profile', { ...COMPLETE_PROFILE });
      expect((await u.call('complete_registration', {})).isError).toBe(false);

      const edit = await u.call('save_profile', { weight: 78.5 });
      expect(edit.isError).toBe(false);
      expect(edit.text).toContain('78.5');

      const invalid = await u.call('save_profile', { weight: 0 });
      expect(invalid.isError).toBe(true);
      expect(invalid.text).toContain(FIELD_HINTS.weight);

      const row = await u.read();
      expect(row.weight).toBe(78.5);
      expect(row.profileStatus).toBe('complete');
    });

    it("never touches another user's profile", async () => {
      const a = await newUser('iso_a');
      const b = await newUser('iso_b');
      await b.call('save_profile', { age: 52, weight: 95, timezone: 'Asia/Tokyo' });
      const bBefore = await b.read();

      await a.call('save_profile', {
        age: 29,
        weight: 64,
        timezone: 'Europe/Lisbon',
        language: 'ru',
        firstName: 'Ana',
      });

      expect(await b.read()).toEqual(bBefore);
      expect(await a.read()).toMatchObject({ age: 29, weight: 64, timezone: 'Europe/Lisbon', languageCode: 'ru' });
    });
  });

  describe('a user row that does not exist', () => {
    it('save_profile for an unknown user id is a system error, not a user error, and creates no row', async () => {
      const ghostId = randomUUID();

      const outcome = await saveProfileOp(deps, { userId: ghostId }, { weight: 80 });
      expect(outcome).toEqual({ ok: false, kind: 'system_error', message: expect.stringContaining(ghostId) });

      const result = await callTool(buildProfileTools({ userId: ghostId, deps }), 'save_profile', { weight: 80 });
      expect(result.isError).toBe(true);
      expect(await userService.getUser(ghostId)).toBeNull();
    });
  });

  describe('complete_registration for a user row that does not exist', () => {
    it('is a system error, not a user error, and creates no row', async () => {
      const ghostId = randomUUID();

      const outcome = await completeRegistrationOp(deps, { userId: ghostId });
      expect(outcome).toEqual({ ok: false, kind: 'system_error', message: expect.stringContaining(ghostId) });

      const result = await callTool(buildProfileTools({ userId: ghostId, deps }), 'complete_registration', {});
      expect(result.isError).toBe(true);
      expect(await userService.getUser(ghostId)).toBeNull();
    });
  });

  describe('complete_registration', () => {
    it('refuses while fields are missing, naming each one, and keeps registration open (ONB-04)', async () => {
      const u = await newUser('incomplete');
      await u.call('save_profile', { age: 34, gender: 'male', height: 182, fitnessLevel: 'beginner' });

      const result = await u.call('complete_registration', {});

      expect(result.isError).toBe(true);
      expect(result.text).toContain('weight');
      expect(result.text).toContain('training goal');
      expect(result.text).not.toContain('fitness level');
      expect((await u.read()).profileStatus).toBe('registration');
    });

    it('completes registration once all six fields are stored (ONB-04, ONB-05)', async () => {
      const u = await newUser('complete');
      await u.call('save_profile', { ...COMPLETE_PROFILE });

      const result = await u.call('complete_registration', {});

      expect(result.isError).toBe(false);
      expect(result.text.toLowerCase()).toContain('complete');
      expect((await u.read()).profileStatus).toBe('complete');
    });

    it("completes only the caller's registration", async () => {
      const a = await newUser('complete_a');
      const b = await newUser('complete_b');
      await a.call('save_profile', { ...COMPLETE_PROFILE });
      await b.call('save_profile', { ...COMPLETE_PROFILE });

      await a.call('complete_registration', {});

      expect((await a.read()).profileStatus).toBe('complete');
      expect((await b.read()).profileStatus).toBe('registration');
    });
  });
});
