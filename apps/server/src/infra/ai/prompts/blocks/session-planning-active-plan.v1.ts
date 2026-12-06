/**
 * The active plan text of the coach context and the `get_plan` tool reply (moved from the retired session-planning
 * phase prompt).
 */
import type { SessionPlanningContextData } from '@domain/training/services/session-planning-context.builder';

type ActivePlanJson = NonNullable<SessionPlanningContextData['activePlan']>['planJson'];

export function buildActivePlanSection(
  name: string,
  planJson: ActivePlanJson,
  opts: { omitTargetWeights?: boolean } = {},
): string {
  if (!planJson) {
    return `Plan: ${name}\n(Plan details not available)`;
  }

  const lines = [
    `Plan: ${name}`,
    `Goal: ${planJson.goal ?? '?'}`,
    `Style: ${planJson.trainingStyle ?? '?'}`,
    '',
    'Session Templates:',
  ];

  for (const template of planJson.sessionTemplates ?? []) {
    lines.push(`\n### ${template.name} (key: ${template.key})`);
    lines.push(`Focus: ${template.focus} | Est. ${template.estimatedDuration} min`);
    lines.push('Exercises:');
    for (const ex of template.exercises) {
      // plan Task 5b (D10): v2 renders sets × reps only — no plan target weight.
      const weight = !opts.omitTargetWeights && ex.targetWeight ? ` @ ${ex.targetWeight}kg` : '';
      lines.push(
        `  - [ID:${ex.exerciseId}] ${ex.exerciseName}: ${ex.targetSets}x${ex.targetReps}${weight} (rest: ${ex.restSeconds}s)`,
      );
    }
  }

  return lines.join('\n');
}
