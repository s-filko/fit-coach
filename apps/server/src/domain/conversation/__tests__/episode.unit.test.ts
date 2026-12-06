import { FactOperationSchema } from '../episode';

describe('FactOperationSchema (fact-lifecycle AC-FL-4 — operations, not a blind upsert)', () => {
  it('parses all four operations with their fields', () => {
    const operations = [
      {
        op: 'add',
        category: 'physical_constraint',
        fact: 'Broken wrist',
        muscleGroup: 'shoulders_front',
        durability: 'long_term',
        reviewInDays: 60,
        phaseNote: 'in a cast',
        evidence: 'сломал запястье',
      },
      { op: 'confirm', factId: '5b0f8a3e-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
      {
        op: 'update',
        factId: '5b0f8a3e-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        fact: 'Trains at home with dumbbells up to 20kg',
        category: 'equipment',
        durability: 'permanent',
        explicitPermanent: true,
      },
      {
        op: 'retract',
        factId: '5b0f8a3e-cccc-4ccc-8ccc-cccccccccccc',
        reason: 'the user said the shoulder is fine now',
      },
    ];
    expect(operations.map(o => FactOperationSchema.parse(o))).toEqual(operations);
  });

  it('is strict: an unknown operation, an unknown field or an unknown category is rejected', () => {
    expect(() => FactOperationSchema.parse({ op: 'delete', factId: '5b0f8a3e-dddd-4ddd-8ddd-dddddddddddd' })).toThrow();
    expect(() =>
      FactOperationSchema.parse({ op: 'confirm', factId: '5b0f8a3e-dddd-4ddd-8ddd-dddddddddddd', extra: 1 }),
    ).toThrow();
    expect(() => FactOperationSchema.parse({ op: 'add', category: 'made_up_category', fact: 'x' })).toThrow();
  });

  it('fact ids must be real uuids — an invented id is a schema rejection, not a silent no-op', () => {
    expect(() => FactOperationSchema.parse({ op: 'confirm', factId: 'fact-1' })).toThrow();
  });

  // BUG-040 (fact-provenance D2): `evidence` is optional on purpose — a missing
  // field SKIPS the operation, it never fails the job.
  it('evidence is optional on every operation (a missing one skips, never fails)', () => {
    expect(() =>
      FactOperationSchema.parse({ op: 'add', category: 'equipment', fact: 'Has a barbell', durability: 'short' }),
    ).not.toThrow();
    expect(() =>
      FactOperationSchema.parse({ op: 'retract', factId: '5b0f8a3e-eeee-4eee-8eee-eeeeeeeeeeee' }),
    ).not.toThrow();
  });
});
