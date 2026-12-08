import {expect, it} from '@effect/vitest';
import {NodeServices} from '@effect/platform-node';
import {Effect, Option, Schema, SchemaTransformation, Stream} from 'effect';

import * as Classify from '../Classify.js';
import * as Show from '../Show.js';
import * as Test from '../Test.js';
import {TestRepository} from '../Test.repository.js';
import {
    getAllTestResults,
    getAllTestRunResults,
    getAllTestRuns,
} from './test-repository-fixtures.js';

/** An evaluation that compares the whole output with the whole expected value. */
const whole = <A>(
    schema: Schema.Codec<A, unknown>,
    label: (output: A, expected: A) => string = () => 'TP',
): Test.Evaluation<A, A, A, A> => ({
    schemas: {result: schema, expected: schema},
    evaluate: (output, expected) =>
        Effect.succeed({
            result: output,
            expected,
            label: label(output, expected),
        }),
    aggregates: [Classify.precision()],
});

it.effect.each(['Failure timeout 日本語', 'total', 'constructor', '__proto__'])(
    'preserves custom label %s through execution and storage',
    label =>
        Effect.gen(function* () {
            const suite = {
                name: 'custom-label',
                schemas: {
                    testCase: {input: Schema.Finite, expected: Schema.Finite},
                },
                testCases: [{input: 1, expected: 1}],
                program: (input: number) => Effect.succeed(input),
                evaluations: {answer: whole(Schema.Finite, () => label)},
            };
            const results = yield* Test.all(suite).pipe(Stream.runCollect);
            const repository = yield* TestRepository;
            const {run} = yield* repository.withTestRun(
                {name: 'custom-label', variant: 'default'},
                run => repository.insertTestResults(results, run, suite),
            );
            expect(results.map(result => result.label)).toEqual([label]);
            expect(
                yield* repository
                    .getTestResultsStream(run, suite)
                    .pipe(Stream.runCollect),
            ).toEqual(results);
        }).pipe(Effect.provide(TestRepository.TestLayer)),
);

it.effect.each([
    '',
    ' padded',
    'padded ',
    'a,b',
    'a\u0000b',
    'a\tb',
    'a\nb',
    'a\u001fb',
    'a\u007fb',
])(
    'rejects invalid label %j at execution and repository write boundaries',
    label =>
        Effect.gen(function* () {
            const suite = {
                name: 'invalid-label',
                schemas: {
                    testCase: {input: Schema.Finite, expected: Schema.Finite},
                },
                testCases: [{input: 1, expected: 1}],
                program: (input: number) => Effect.succeed(input),
                evaluations: {answer: whole(Schema.Finite, () => label)},
            };
            const executionError = yield* Test.all(suite).pipe(
                Stream.runDrain,
                Effect.flip,
            );
            const repository = yield* TestRepository;
            const writeError = yield* repository
                .withTestRun({name: suite.name, variant: 'default'}, run =>
                    repository.insertTestResult(
                        {
                            id: 'invalid',
                            hashTestCase: 'case',
                            evaluation: 'answer',
                            ordering: 0,
                            input: 1,
                            result: 1,
                            expected: 1,
                            label,
                            tags: [],
                        },
                        run,
                        suite,
                    ),
                )
                .pipe(Effect.flip);
            expect([executionError, writeError]).toMatchObject(
                Array.from({length: 2}, () => ({
                    _tag: 'TestValueError',
                    suite: suite.name,
                    caseNumber: 1,
                    evaluation: 'answer',
                    field: 'evaluation.label',
                    operation: 'encode',
                    cause: {_tag: 'SchemaError'},
                })),
            );
            expect(yield* getAllTestResults).toEqual([]);
        }).pipe(Effect.provide(TestRepository.TestLayer)),
);

it.effect(
    'keeps original case values and stores only the evaluated output',
    () =>
        Effect.gen(function* () {
            const Case = Schema.Struct({
                amount: Schema.BigInt,
                at: Schema.Date,
            });
            const input = {
                amount: 9_007_199_254_740_993n,
                at: new Date('2026-01-01T00:00:00Z'),
            };
            const expected = {...input};
            let programInput: typeof input | undefined;
            let evaluationExpected: typeof expected | undefined;
            const suite = {
                name: 'original-values',
                schemas: {testCase: {input: Case, expected: Case}},
                testCases: [{input, expected}],
                variants: {
                    A: {
                        program: (value: typeof input) => {
                            programInput = value;
                            // Only evaluate's selected values must be serializable.
                            return Effect.succeed({
                                getAmount: () => value.amount,
                            });
                        },
                    },
                },
                evaluations: {
                    amount: {
                        schemas: {
                            result: Schema.BigInt,
                            expected: Schema.BigInt,
                        },
                        evaluate: (
                            output: {getAmount: () => bigint},
                            target: typeof expected,
                        ) => {
                            evaluationExpected = target;
                            return Effect.succeed({
                                result: output.getAmount(),
                                expected: target.amount,
                                label: 'TP',
                            });
                        },
                        aggregates: [Classify.precision()] as const,
                    },
                },
            };
            const results = yield* Test.all(suite, {variant: 'A'}).pipe(
                Stream.runCollect,
            );
            const repository = yield* TestRepository;
            const {run} = yield* repository.withTestRun(
                {name: 'original-values', variant: 'A'},
                run => repository.insertTestResults(results, run, suite),
            );
            const saved = yield* repository
                .getTestResultsStream(run, suite)
                .pipe(Stream.runCollect);
            expect(programInput).toBe(input);
            expect(evaluationExpected).toBe(expected);
            // Results carry detached copies; see the shared-value mutation test.
            expect(results[0].input).toStrictEqual(input);
            expect(saved).toEqual(results);
            expect(saved[0].input.at).toBeInstanceOf(Date);
            expect(
                (yield* getAllTestResults).map(({input, result, expected}) => ({
                    input,
                    result,
                    expected,
                })),
            ).toEqual([
                {
                    input: {
                        amount: '9007199254740993',
                        at: '2026-01-01T00:00:00.000Z',
                    },
                    result: '9007199254740993',
                    expected: '9007199254740993',
                },
            ]);
        }).pipe(Effect.provide(TestRepository.TestLayer)),
);

it.effect(
    'keeps a result as hashed when a later evaluation mutates the shared value',
    () =>
        Effect.gen(function* () {
            const at = '2026-01-01T00:00:00.000Z';
            const first = whole(Schema.Date);
            const suite = {
                name: 'shared-value',
                schemas: {
                    testCase: {input: Schema.Date, expected: Schema.Date},
                },
                testCases: [{input: new Date(at), expected: new Date(at)}],
                program: (input: Date) => Effect.succeed(new Date(input)),
                evaluations: {
                    first,
                    mutating: {
                        ...first,
                        // Changes the Date that `first` returned as its result.
                        evaluate: (output: Date, expected: Date) =>
                            Effect.sync(() => {
                                output.setUTCFullYear(2000);
                                return {result: output, expected, label: 'TP'};
                            }),
                    },
                },
            };
            const results = yield* Test.all(suite).pipe(Stream.runCollect);
            const [unmutated] = yield* Test.all({
                ...suite,
                evaluations: {first},
            }).pipe(Stream.runCollect);
            const repository = yield* TestRepository;
            const {run} = yield* repository.withTestRun(
                {name: suite.name, variant: 'default'},
                run => repository.insertTestResults(results, run, suite),
            );
            const [snapshot] = yield* repository.commitTestRuns([run]);
            expect({
                results: results.map(({result}) => result.toISOString()),
                firstId: results[0].id,
                saved: yield* repository
                    .getTestResultsStream(snapshot, suite)
                    .pipe(Stream.runCollect),
            }).toEqual({
                results: [at, '2000-01-01T00:00:00.000Z'],
                firstId: unmutated.id,
                saved: results,
            });
        }).pipe(Effect.provide(TestRepository.TestLayer)),
);

it.effect(
    'hashes encoded records independently of object key order and retains array order',
    () =>
        Effect.gen(function* () {
            const Value = Schema.Struct({
                values: Schema.Record(Schema.String, Schema.BigInt),
                sequence: Schema.Array(Schema.BigInt),
            });
            const first = {values: {a: 1n, b: 2n}, sequence: [1n, 2n]};
            const reordered = {sequence: [1n, 2n], values: {b: 2n, a: 1n}};
            const reversed = {...first, sequence: [2n, 1n]};
            const equals = Schema.toEquivalence(Value);
            const suite = {
                name: 'stable-json',
                schemas: {testCase: {input: Value, expected: Value}},
                variants: {
                    A: {
                        program: (input: typeof Value.Type) =>
                            Effect.succeed(input),
                    },
                },
                evaluations: {
                    value: whole(Value, (output, expected) =>
                        equals(output, expected) ? 'TP' : 'FP',
                    ),
                },
            };
            const results = yield* Test.all(
                {
                    ...suite,
                    testCases: [
                        {input: first, expected: first},
                        {input: reordered, expected: reordered},
                        {input: reversed, expected: first},
                    ],
                },
                {variant: 'A'},
            ).pipe(Stream.runCollect);
            const again = yield* Test.all(
                {
                    ...suite,
                    testCases: [{input: reordered, expected: reordered}],
                },
                {variant: 'A'},
            ).pipe(Stream.runCollect);
            expect(
                results.map(({ordering, label}) => ({ordering, label})),
            ).toEqual([
                {ordering: 0, label: 'TP'},
                {ordering: 2, label: 'FP'},
            ]);
            expect([again[0].hashTestCase, again[0].id]).toEqual([
                results[0].hashTestCase,
                results[0].id,
            ]);
            expect(results[1].hashTestCase).not.toBe(results[0].hashTestCase);
        }),
);

it.effect(
    'gives results that differ only in score different IDs, including a missing score and 0',
    () =>
        Effect.gen(function* () {
            const ids = yield* Effect.forEach([undefined, 0, 1], score =>
                Test.all({
                    name: 'score-identity',
                    schemas: {
                        testCase: {
                            input: Schema.Finite,
                            expected: Schema.Finite,
                        },
                    },
                    testCases: [{input: 1, expected: 1}],
                    program: (input: number) => Effect.succeed(input),
                    evaluations: {
                        error: {
                            schemas: {
                                result: Schema.Finite,
                                expected: Schema.Finite,
                            },
                            evaluate: (output, expected) =>
                                Effect.succeed({
                                    result: output,
                                    expected,
                                    label: 'TP',
                                    score,
                                }),
                            aggregates: [Classify.precision()],
                        },
                    },
                }).pipe(
                    Stream.runCollect,
                    Effect.map(([result]) => result.id),
                ),
            );
            expect(new Set(ids).size).toBe(3);
        }),
);

it.effect.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
])('rejects the score %s with an error that names the evaluation', score =>
    Effect.gen(function* () {
        const error = yield* Test.all({
            name: 'non-finite-score',
            schemas: {
                testCase: {input: Schema.Finite, expected: Schema.Finite},
            },
            testCases: [{input: 1, expected: 1}],
            program: (input: number) => Effect.succeed(input),
            evaluations: {
                error: {
                    schemas: {
                        result: Schema.Finite,
                        expected: Schema.Finite,
                    },
                    evaluate: (output, expected) =>
                        Effect.succeed({
                            result: output,
                            expected,
                            label: 'TP',
                            score,
                        }),
                    aggregates: [Classify.precision()],
                },
            },
        }).pipe(Stream.runDrain, Effect.flip);
        expect(error).toMatchObject({
            _tag: 'TestValueError',
            suite: 'non-finite-score',
            caseNumber: 1,
            evaluation: 'error',
            field: 'evaluation.score',
            operation: 'encode',
        });
    }),
);

const invalidInputs: ReadonlyArray<{
    name: string;
    schema: Schema.Codec<unknown, unknown>;
    value: unknown;
    operation: 'encode' | 'roundTrip';
}> = [
    {
        name: 'bigint without a known encoding',
        schema: Schema.Unknown,
        value: 1n,
        operation: 'encode',
    },
    {
        name: 'an undeclared field',
        schema: Schema.Struct({amount: Schema.BigInt}),
        value: {amount: 1n, extra: true},
        operation: 'encode',
    },
    {
        name: 'an ambiguous union',
        schema: Schema.Union([Schema.BigInt, Schema.String]),
        value: '123',
        operation: 'roundTrip',
    },
    {
        name: 'a lossy custom transformation',
        schema: Schema.String.pipe(
            Schema.decode(
                SchemaTransformation.transform({
                    decode: value => value,
                    encode: value => value.toLowerCase(),
                }),
            ),
        ),
        value: 'KEEP THIS',
        operation: 'roundTrip',
    },
];

it.effect.each(invalidInputs)(
    'rejects $name before running the program',
    ({schema, value, operation}) =>
        Effect.gen(function* () {
            let calls = 0;
            const error = yield* Test.all({
                name: 'invalid-input',
                schemas: {testCase: {input: schema, expected: Schema.Finite}},
                testCases: [{input: value, expected: 1}],
                program: () => Effect.sync(() => ++calls),
                evaluations: {value: whole(Schema.Finite)},
            }).pipe(Stream.runDrain, Effect.flip);
            expect({calls, error}).toMatchObject({
                calls: 0,
                error: {
                    _tag: 'TestValueError',
                    suite: 'invalid-input',
                    caseNumber: 1,
                    field: 'testCase.input',
                    operation,
                    cause: {_tag: 'SchemaError'},
                },
            });
        }),
);

it.effect.each(['result', 'expected'] as const)(
    'rejects an invalid evaluated %s without emitting part of a case',
    field =>
        Effect.gen(function* () {
            const Value = Schema.BigInt.check(
                Schema.makeFilter(value => value >= 0n),
            );
            const emitted: Test.TestResult[] = [];
            const error = yield* Test.all({
                name: 'invalid-evaluation-value',
                schemas: {testCase: {input: Schema.Finite, expected: Value}},
                testCases: [{input: 1, expected: 1n}],
                program: () => Effect.succeed(1n),
                evaluations: {
                    first: whole(Value),
                    second: {
                        schemas: {result: Value, expected: Value},
                        evaluate: (output, expected) =>
                            Effect.succeed({
                                result: field === 'result' ? -1n : output,
                                expected: field === 'expected' ? -1n : expected,
                                label: 'FP',
                            }),
                        aggregates: [Classify.precision()],
                    },
                },
            }).pipe(
                Stream.tap(result =>
                    Effect.sync(() => {
                        emitted.push(result);
                    }),
                ),
                Stream.runDrain,
                Effect.flip,
            );
            expect({emitted, error}).toMatchObject({
                emitted: [],
                error: {
                    _tag: 'TestValueError',
                    suite: 'invalid-evaluation-value',
                    caseNumber: 1,
                    evaluation: 'second',
                    field: `evaluation.${field}`,
                    operation: 'encode',
                },
            });
        }),
);

it.effect(
    'saving and rendering reject lossy values through the same error channel',
    () =>
        Effect.gen(function* () {
            const Value = Schema.Union([Schema.BigInt, Schema.String]);
            const suite = {
                name: 'lossy-result',
                schemas: {testCase: {input: Schema.Finite}},
                evaluations: {amount: whole(Value)},
            };
            const repository = yield* TestRepository;
            const result: Test.TestResult<number, string, string> = {
                id: 'lossy',
                hashTestCase: 'case',
                evaluation: 'amount',
                ordering: 0,
                label: 'TP',
                input: 1,
                result: '123',
                expected: '123',
                tags: [],
            };
            const saveError = yield* repository
                .withTestRun({name: 'lossy-result', variant: 'A'}, run =>
                    repository.insertTestResult(result, run, suite),
                )
                .pipe(Effect.flip);
            const run = Option.getOrThrow(
                yield* repository.getLatestTestRun({
                    name: 'lossy-result',
                    variant: 'A',
                }),
            );
            const displayError = yield* Show.prepareSummary(
                Stream.make({
                    testResult: result,
                    previousTestResult: Option.none(),
                }),
                {suite},
            ).pipe(
                Effect.scoped,
                Effect.provide(NodeServices.layer),
                Effect.flip,
            );
            const commitError = yield* repository
                .commitTestRuns([run])
                .pipe(Effect.flip);
            expect({
                errors: [saveError, displayError].map(error =>
                    error._tag === 'TestValueError'
                        ? {
                              tag: error._tag,
                              field: error.field,
                              operation: error.operation,
                          }
                        : error._tag,
                ),
                state: run.state,
                saved: yield* repository
                    .getTestResultsStream(run, suite)
                    .pipe(Stream.runCollect),
                commit: commitError._tag,
            }).toEqual({
                errors: Array.from({length: 2}, () => ({
                    tag: 'TestValueError',
                    field: 'evaluation.result',
                    operation: 'roundTrip',
                })),
                state: 'Failed',
                saved: [],
                commit: 'TestRunIncomplete',
            });
        }).pipe(Effect.provide(TestRepository.TestLayer)),
);

it.effect.each(
    (['from', 'to'] as const).flatMap(side =>
        (
            [
                'testCase.input',
                'evaluation.result',
                'evaluation.expected',
            ] as const
        ).map(field => ({side, field})),
    ),
)(
    'attributes incompatible $field codecs to the $side saved suite without changing storage',
    ({side, field}) =>
        Effect.gen(function* () {
            const repository = yield* TestRepository;
            const schemas = {
                testCase: {input: Schema.Finite, expected: Schema.Finite},
            };
            const evaluations = {result: whole(Schema.Finite)};
            let calls = 0;
            const save = (name: string, variant: string, value: number) =>
                repository.withTestRun({name, variant}, run =>
                    Test.all(
                        {
                            name,
                            schemas,
                            evaluations,
                            testCases: [
                                {input: value, expected: value, tags: [name]},
                            ],
                            variants: {
                                [variant]: {
                                    program: (input: number) =>
                                        Effect.sync(() => {
                                            calls++;
                                            return input;
                                        }),
                                },
                            },
                        },
                        {variant},
                    ).pipe(
                        Stream.runCollect,
                        Effect.flatMap(results =>
                            repository.insertTestResults(results, run, {
                                schemas,
                                evaluations,
                            }),
                        ),
                    ),
                );
            const {run: cachedFrom} = yield* save('saved-from-suite', 'A', 1);
            const {run: cachedTo} = yield* save('saved-to-suite', 'B', 2);
            const [from, to] = yield* repository.commitTestRuns([
                cachedFrom,
                cachedTo,
            ]);
            const snapshot = Effect.gen(function* () {
                return {
                    runs: yield* getAllTestRuns,
                    results: yield* getAllTestResults,
                    runResults: yield* getAllTestRunResults,
                    baselines: [
                        yield* repository.getBaselineTestRun(from),
                        yield* repository.getBaselineTestRun(to),
                    ],
                    decoded: [
                        yield* repository
                            .getTestResultsStream(from, {schemas, evaluations})
                            .pipe(Stream.runCollect),
                        yield* repository
                            .getTestResultsStream(to, {schemas, evaluations})
                            .pipe(Stream.runCollect),
                    ],
                };
            });
            const before = yield* snapshot;
            const invalid = side === 'from' ? 1 : 2;
            const Allowed = Schema.Finite.check(
                Schema.makeFilter(value => value !== invalid),
            );
            const incompatible = {
                name: 'incompatible',
                schemas: {
                    testCase: {
                        input:
                            field === 'testCase.input'
                                ? Allowed
                                : Schema.Finite,
                    },
                },
                evaluations: {
                    result: {
                        ...whole(Schema.Finite),
                        schemas: {
                            result:
                                field === 'evaluation.result'
                                    ? Allowed
                                    : Schema.Finite,
                            expected:
                                field === 'evaluation.expected'
                                    ? Allowed
                                    : Schema.Finite,
                        },
                    },
                },
            };
            const comparison = yield* Test.compareRuns({
                from,
                to,
                suite: incompatible,
            }).pipe(Stream.runDrain, Effect.flip);
            const summary = yield* Test.summarizeRun({
                run: side === 'from' ? from : to,
                suite: incompatible,
            }).pipe(Effect.flip);
            expect([comparison, summary]).toMatchObject(
                Array.from({length: 2}, () => ({
                    _tag: 'TestValueError',
                    suite: side === 'from' ? from.name : to.name,
                    caseNumber: 1,
                    evaluation: 'result',
                    field,
                    operation: 'decode',
                    cause: {_tag: 'SchemaError'},
                })),
            );
            expect({calls, saved: yield* snapshot}).toEqual({
                calls: 2,
                saved: before,
            });
        }).pipe(Effect.provide(TestRepository.TestLayer)),
);
