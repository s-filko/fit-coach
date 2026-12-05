/**
 * Profile writes — the one implementation behind the agent `save_profile` / `complete_registration` tools and the
 * LangGraph `save_profile_fields`, `save_timezone`, `set_language`, `complete_registration` tools
 * (claude-runtime-r1 T11a). Field rules live in `registration.validation`; timezone in `@shared/date-utils`.
 */
import { ok, systemError, type ToolOutcome, userError } from '@domain/conversation/tool-outcome';
import type { IUserService } from '@domain/user/ports';
import {
  FIELD_HINTS,
  FIELD_LABELS,
  fieldValidators,
  type ProfileDataKey,
  REQUIRED_FIELDS,
  validateExtractedFields,
} from '@domain/user/services/registration.validation';
import type { User } from '@domain/user/services/user.service';

import { isValidTimezone } from '@shared/date-utils';
import { createLogger } from '@shared/logger';

const log = createLogger('profile-op');

export interface ProfileInput {
  age?: number;
  gender?: 'male' | 'female';
  height?: number;
  weight?: number;
  fitnessLevel?: 'beginner' | 'intermediate' | 'advanced';
  fitnessGoal?: string;
  firstName?: string;
  timezone?: string;
  language?: 'ru' | 'en';
}

export interface ProfileOpDeps {
  userService: IUserService;
}

/**
 * Validates every given field, stores the valid ones in one write and names each invalid one with its hint.
 * Never touches `profileStatus`.
 */
export async function saveProfileOp(
  deps: ProfileOpDeps,
  ctx: { userId: string },
  input: ProfileInput,
): Promise<ToolOutcome> {
  const toSave: Partial<User> = {};
  const saved: string[] = [];
  const rejected: string[] = [];

  const validated = validateExtractedFields(input as Record<string, unknown>);
  for (const key of Object.keys(fieldValidators) as ProfileDataKey[]) {
    if (input[key] == null) {
      continue;
    }
    const value = validated[key];
    if (value === undefined) {
      rejected.push(`${FIELD_LABELS[key]} (${FIELD_HINTS[key]})`);
    } else {
      Object.assign(toSave, { [key]: value });
      saved.push(`${FIELD_LABELS[key]} ${String(value)}`);
    }
  }

  if (input.firstName !== undefined) {
    const firstName = input.firstName.trim();
    if (firstName) {
      toSave.firstName = firstName;
      saved.push(`first name ${firstName}`);
    } else {
      rejected.push('first name (must not be blank)');
    }
  }

  if (input.timezone !== undefined) {
    if (isValidTimezone(input.timezone)) {
      toSave.timezone = input.timezone;
      saved.push(`timezone ${input.timezone}`);
    } else {
      rejected.push(`timezone "${input.timezone}" (not an IANA timezone, e.g. "Europe/Berlin")`);
    }
  }

  if (input.language !== undefined) {
    toSave.languageCode = input.language;
    saved.push(`language ${input.language}`);
  }

  if (saved.length === 0) {
    return userError(
      rejected.length === 0 ? 'No valid fields to save.' : `Nothing saved. Invalid: ${rejected.join('; ')}.`,
    );
  }

  const updated = await deps.userService.updateProfileData(ctx.userId, toSave);
  if (!updated) {
    log.error({ userId: ctx.userId }, 'save profile: no user row was updated');
    return systemError(`Failed to update the profile: user ${ctx.userId} not found.`);
  }

  const savedText = `Saved: ${saved.join(', ')}.`;
  return rejected.length === 0 ? ok(savedText) : userError(`${savedText} Invalid, not saved: ${rejected.join('; ')}.`);
}

/** Marks registration complete once every required field is stored; names the missing ones otherwise. */
export async function completeRegistrationOp(deps: ProfileOpDeps, ctx: { userId: string }): Promise<ToolOutcome> {
  const user = await deps.userService.getUser(ctx.userId);
  if (!user) {
    log.error({ userId: ctx.userId }, 'complete registration: user not found');
    return systemError(`Error: user not found (id: ${ctx.userId}).`);
  }

  const missing = REQUIRED_FIELDS.filter(k => {
    const v = user[k];
    return v === undefined || v === null || v === '';
  });
  if (missing.length > 0) {
    return userError(`Cannot complete registration — still missing: ${missing.map(k => FIELD_LABELS[k]).join(', ')}.`);
  }

  await deps.userService.updateProfileData(ctx.userId, { profileStatus: 'complete' });
  return ok('Registration complete. Profile saved.');
}
