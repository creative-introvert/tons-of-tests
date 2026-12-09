import {
    Aggregate,
    Classify,
    Label,
    Measure,
    Valence,
} from '@creative-introvert/tons-of-tests';
import * as CLI from '@creative-introvert/tons-of-tests-cli';
import {Effect, Option, Schema} from 'effect';

const Person = Schema.Struct({
    age: Schema.Finite,
    occupation: Schema.NullOr(Schema.String),
});
type Person = typeof Person.Type;

const classifyOccupation = Classify.makeClassify({
    isEqual: Schema.toEquivalence(Schema.NullOr(Schema.String)),
});

// Fixed estimates keep this example runnable without an LLM service.
const estimatePerson = (description: string): Effect.Effect<Person> =>
    Effect.succeed(
        description.startsWith('Retired')
            ? {age: 64, occupation: 'teacher'}
            : description.startsWith('Student')
              ? {age: 21, occupation: 'student'}
              : {age: 40, occupation: 'unknown'},
    );

// Custom aggregates are folds. `Aggregate.make` infers the state and hides it from the suite.
// Without a valence, an aggregate uses its evaluation's valence.
const rootMeanSquare = Aggregate.make({
    name: 'rms',
    initial: () => ({sumSq: 0, n: 0}),
    step: (state, {measure}) =>
        measure === undefined
            ? state
            : {sumSq: state.sumSq + measure ** 2, n: state.n + 1},
    finish: ({sumSq, n}) =>
        n === 0 ? Option.none() : Option.some(Math.sqrt(sumSq / n)),
});

CLI.run({
    testSuite: {
        name: 'estimate-person',
        testCases: [
            {
                input: 'Retired teacher, 67, ...',
                expected: {age: 67, occupation: 'teacher'},
                tags: ['retired'],
            },
            {
                input: 'Student, 22, ...',
                expected: {age: 22, occupation: 'student'},
                tags: ['student'],
            },
            {
                input: 'Nurse, 38, ...',
                expected: {age: 38, occupation: 'nurse'},
            },
        ],
        program: estimatePerson,
        schemas: {testCase: {input: Schema.String, expected: Person}},
        // The names (`ageError`, `occupationMatch`) are yours.
        // Reports filter by them, e.g. `--evaluations ageError`.
        evaluations: {
            ageError: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                // A higher measure is worse.
                valence: Valence.NEGATIVE,
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: output.age,
                        expected: expected.age,
                        label:
                            Math.abs(output.age - expected.age) <= 2
                                ? 'TP'
                                : 'FP',
                        // Optional. Must be finite, and doesn't go through the schemas.
                        measure: Math.abs(output.age - expected.age),
                    }),
                aggregates: [
                    Measure.median(),
                    Measure.percentile({p: 95}),
                    Measure.percentile({p: 99, name: 'worst 1%'}),
                    Measure.count(),
                    Classify.precision(),
                    rootMeanSquare,
                ],
            },
            occupationMatch: {
                schemas: {
                    actual: Schema.NullOr(Schema.String),
                    expected: Schema.NullOr(Schema.String),
                },
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: output.occupation,
                        expected: expected.occupation,
                        // Custom labels sit next to the confusion labels.
                        label:
                            output.occupation === 'unknown'
                                ? 'refused'
                                : classifyOccupation(
                                      output.occupation,
                                      expected.occupation,
                                  ),
                    }),
                aggregates: [
                    // Only read TP, FP, and FN. `refused` drops out.
                    Classify.precision(),
                    Classify.recall(),
                    // Custom labels get their valence here.
                    Label.share({label: 'refused', valence: Valence.NEGATIVE}),
                    Label.count({label: 'TP'}),
                ],
            },
        },
    },
    snapshotPath: 'estimate-person.db',
});
