import * as t from '@effect/vitest';
import {
    Deferred,
    Effect,
    Exit,
    Fiber,
    Option,
    Result,
    Schema,
    Stream,
} from 'effect';

import * as Aggregate from '../Aggregate.js';
import * as Classify from '../Classify.js';
import * as Label from '../Label.js';
import * as Measure from '../Measure.js';
import type {EvaluationStats, TestResult} from '../Test.js';
import * as Test from '../Test.js';
import {
    TestRepository,
    TestRun,
    type TestResultSchemas,
} from '../Test.repository.js';
import {NEGATIVE, NEUTRAL, POSITIVE} from '../Valence.js';
import {makeSha256, resultKey} from './Test.js';

const numberValues = {actual: Schema.Finite, expected: Schema.Finite};

const answer: Test.Evaluation<number, number, number, number> = {
    schemas: numberValues,
    evaluate: (output, expected) =>
        Effect.succeed({
            actual: output,
            expected,
            label: output === expected ? 'TP' : 'FP',
        }),
    aggregates: [Label.count({label: 'TP'})],
};

const numberSuite = {
    name: 'numbers',
    schemas: {testCase: {input: Schema.Finite, expected: Schema.Finite}},
    evaluations: {answer},
};

/** A result of a case whose expected value equals its input. */
const mkResult = ({
    input,
    actual = input,
    evaluation = 'answer',
    label = 'TP',
    caseIndex = 0,
}: {
    input: number;
    actual?: number;
    evaluation?: string;
    label?: string;
    caseIndex?: number;
}): TestResult<number, number, number> => {
    const caseHash = makeSha256({input, expected: input});
    return {
        id: makeSha256({
            caseHash,
            evaluation,
            label,
            input,
            actual,
            expected: input,
        }),
        caseHash,
        evaluation,
        caseIndex,
        label,
        input,
        actual,
        expected: input,
        tags: [],
    };
};

const saveRun = <I>(
    selection: Pick<TestRun, 'suite' | 'variant'>,
    results: ReadonlyArray<TestResult<I>>,
    suite: TestResultSchemas<I>,
) =>
    Effect.gen(function* () {
        const repository = yield* TestRepository;
        const saved = yield* repository.withTestRun(selection, run =>
            repository.insertTestResults(results, run, suite),
        );
        return saved.run;
    });

/** Drops `format`, which only compares by reference. */
const view = (summaries: ReadonlyArray<EvaluationStats>) =>
    summaries.map(({evaluation, cases, aggregates}) => ({
        evaluation,
        cases,
        aggregates: aggregates.map(({name, valence, value}) => ({
            name,
            valence,
            value,
        })),
    }));

t.describe('variant selection', () => {
    t.it.effect.each([undefined, 'default'])(
        'selects the single program for %s',
        variant =>
            Effect.gen(function* () {
                const program = (input: number) => Effect.succeed(input);
                const suite = {
                    ...numberSuite,
                    testCases: [{input: 1, expected: 1}],
                    program,
                };
                const selected = yield* Test.selectVariant(suite, variant);
                const results = yield* Test.execute(suite, {variant}).pipe(
                    Stream.runCollect,
                );
                t.expect(selected).toEqual({name: 'default', program});
                t.expect(
                    results.map(({actual, label}) => ({actual, label})),
                ).toEqual([{actual: 1, label: 'TP'}]);
            }),
    );

    t.it.effect.each([
        {variants: ['A'], variant: undefined, tag: 'TestVariantRequired'},
        {variants: ['A', 'B'], variant: 'C', tag: 'TestVariantNotFound'},
        {variants: [], variant: undefined, tag: 'TestVariantRequired'},
        {variants: [], variant: 'A', tag: 'TestVariantNotFound'},
    ])(
        'rejects selection $variant from $variants before consuming cases',
        ({variants, variant, tag}) =>
            Effect.gen(function* () {
                let cases = 0;
                let programs = 0;
                let evaluations = 0;
                const program = (input: number) =>
                    Effect.sync(() => {
                        programs++;
                        return input;
                    });
                const suite = {
                    ...numberSuite,
                    testCases: Stream.fromEffect(
                        Effect.sync(() => {
                            cases++;
                            return {input: 1, expected: 1};
                        }),
                    ),
                    variants: Object.fromEntries(
                        variants.map(name => [name, {program}]),
                    ),
                    evaluations: {
                        answer: {
                            ...answer,
                            evaluate: (output: number, expected: number) => {
                                evaluations++;
                                return answer.evaluate(output, expected);
                            },
                        },
                    },
                };
                const selectionError = yield* Test.selectVariant(
                    suite,
                    variant,
                ).pipe(Effect.flip);
                const executionError = yield* Test.execute(suite, {
                    variant,
                }).pipe(Stream.runDrain, Effect.flip);
                t.expect({
                    selection: selectionError._tag,
                    execution: executionError._tag,
                    cases,
                    programs,
                    evaluations,
                }).toEqual({
                    selection: tag,
                    execution: tag,
                    cases: 0,
                    programs: 0,
                    evaluations: 0,
                });
            }),
    );

    t.it.effect('rejects an unknown selection for a single-program suite', () =>
        Effect.gen(function* () {
            const error = yield* Test.selectVariant(
                {
                    name: 'single-program',
                    program: (input: number) => Effect.succeed(input),
                },
                'A',
            ).pipe(Effect.flip);
            t.expect(error._tag).toBe('TestVariantNotFound');
        }),
    );

    t.it.effect.each([' A ', 'A:B', 'Run:1'])(
        'preserves variant ID %s exactly',
        name =>
            Effect.gen(function* () {
                const program = (input: number) => Effect.succeed(input);
                const selected = yield* Test.selectVariant(
                    {name: 'exact-id', variants: {[name]: {program}}},
                    name,
                );
                t.expect(selected).toEqual({name, program});
            }),
    );

    t.it.effect.each(['', 'A,B', 'run:1'])(
        'rejects invalid variant ID %s before consuming cases',
        invalidName =>
            Effect.gen(function* () {
                let cases = 0;
                let programs = 0;
                const program = (input: number) =>
                    Effect.sync(() => {
                        programs++;
                        return input;
                    });
                const exit = yield* Test.execute(
                    {
                        ...numberSuite,
                        testCases: Stream.fromEffect(
                            Effect.sync(() => {
                                cases++;
                                return {input: 1, expected: 1};
                            }),
                        ),
                        variants: {
                            A: {program},
                            [invalidName]: {program},
                        },
                    },
                    {variant: 'A'},
                ).pipe(Stream.runDrain, Effect.exit);
                t.expect({defect: Exit.hasDies(exit), cases, programs}).toEqual(
                    {defect: true, cases: 0, programs: 0},
                );
            }),
    );

    t.it.effect.each(['both', 'neither'] as const)(
        'rejects %s program definitions before consuming cases',
        shape =>
            Effect.gen(function* () {
                let cases = 0;
                let programs = 0;
                const program = (input: number) =>
                    Effect.sync(() => {
                        programs++;
                        return input;
                    });
                const shared = {
                    ...numberSuite,
                    testCases: Stream.fromEffect(
                        Effect.sync(() => {
                            cases++;
                            return {input: 1, expected: 1};
                        }),
                    ),
                };
                const suite =
                    shape === 'both'
                        ? {...shared, program, variants: {A: {program}}}
                        : shared;
                // @ts-expect-error JavaScript callers can supply both forms or neither.
                const output = Test.execute(suite, {variant: 'A'});
                const exit = yield* output.pipe(Stream.runDrain, Effect.exit);
                t.expect({defect: Exit.hasDies(exit), cases, programs}).toEqual(
                    {defect: true, cases: 0, programs: 0},
                );
            }),
    );

    t.it.effect(
        'runs each variant independently and keeps shared case identities',
        () =>
            Effect.gen(function* () {
                const calls: string[] = [];
                const suite = {
                    ...numberSuite,
                    testCases: [
                        {input: 1, expected: 2},
                        {input: 1, expected: 2},
                        {input: 2, expected: 4},
                    ],
                    variants: {
                        A: {
                            program: (input: number) =>
                                Effect.sync(() => {
                                    calls.push(`A:${input}`);
                                    return input * 2;
                                }),
                        },
                        B: {
                            program: (input: number) =>
                                Effect.sync(() => {
                                    calls.push(`B:${input}`);
                                    return input * 3;
                                }),
                        },
                    },
                };
                const first = yield* Test.execute(suite, {variant: 'A'}).pipe(
                    Stream.runCollect,
                );
                t.expect(calls).toEqual(['A:1', 'A:2']);
                const second = yield* Test.execute(suite, {variant: 'B'}).pipe(
                    Stream.runCollect,
                );
                t.expect(calls).toEqual(['A:1', 'A:2', 'B:1', 'B:2']);
                t.expect(
                    first.map(({actual, label}) => ({actual, label})),
                ).toEqual([
                    {actual: 2, label: 'TP'},
                    {actual: 4, label: 'TP'},
                ]);
                t.expect(
                    second.map(({actual, label}) => ({actual, label})),
                ).toEqual([
                    {actual: 3, label: 'FP'},
                    {actual: 6, label: 'FP'},
                ]);
                t.expect(first.map(resultKey)).toEqual(second.map(resultKey));
            }),
    );
});

t.describe('all', () => {
    const cases = [
        {input: 1, expected: 2},
        {input: 2, expected: 4},
        {input: 3, expected: 6},
    ] as const;

    t.it.effect.each(['array', 'stream'] as const)(
        'skips repeated %s cases before inference and resets the filter for each execution',
        source =>
            Effect.gen(function* () {
                const cases = [
                    {input: 1, expected: 2, tags: ['first']},
                    {input: 1, expected: 2, tags: ['duplicate']},
                    {input: 1, expected: 3, tags: ['different expectation']},
                    {input: 2, expected: 4, tags: ['second']},
                    {input: 2, expected: 4, tags: ['duplicate']},
                ];
                let calls = 0;
                const results = Test.execute(
                    {
                        ...numberSuite,
                        testCases:
                            source === 'array'
                                ? cases
                                : Stream.fromIterable(cases),
                        program: (input: number) =>
                            Effect.sync(() => {
                                calls++;
                                return input * 2;
                            }),
                    },
                    {concurrency: 2},
                );
                const first = yield* results.pipe(Stream.runCollect);
                const second = yield* results.pipe(Stream.runCollect);
                t.expect({
                    calls,
                    runs: [first, second].map(rows =>
                        rows.map(({input, expected, caseIndex, tags}) => ({
                            input,
                            expected,
                            caseIndex,
                            tags,
                        })),
                    ),
                }).toEqual({
                    calls: 6,
                    runs: Array.from({length: 2}, () => [
                        {input: 1, expected: 2, caseIndex: 0, tags: ['first']},
                        {
                            input: 1,
                            expected: 3,
                            caseIndex: 2,
                            tags: ['different expectation'],
                        },
                        {input: 2, expected: 4, caseIndex: 3, tags: ['second']},
                    ]),
                });
            }),
    );

    t.it.effect.each([
        {source: 'array', testCases: cases},
        {source: 'stream', testCases: Stream.fromIterable(cases)},
    ])('$source test cases keep source order', ({testCases}) =>
        Effect.gen(function* () {
            const results = yield* Test.execute({
                ...numberSuite,
                testCases,
                program: (input: number) => Effect.succeed(input * 2),
            }).pipe(Stream.runCollect);

            t.expectTypeOf(results[0].actual).toEqualTypeOf<number>();
            t.expect(
                results.map(({input, caseIndex}) => ({input, caseIndex})),
            ).toEqual([
                {input: 1, caseIndex: 0},
                {input: 2, caseIndex: 1},
                {input: 3, caseIndex: 2},
            ]);
        }),
    );

    t.it.effect(
        'runs the program once per case, each evaluation once per case, and emits results by case, then declared order',
        () =>
            Effect.gen(function* () {
                const calls = {program: 0, first: 0, second: 0};
                const counted = (
                    name: 'first' | 'second',
                ): Test.Evaluation<number, number, number, number> => ({
                    ...answer,
                    evaluate: (output, expected) =>
                        Effect.suspend(() => {
                            calls[name]++;
                            return answer.evaluate(output, expected);
                        }),
                });
                const results = yield* Test.execute(
                    {
                        ...numberSuite,
                        testCases: [1, 2, 3].map(n => ({
                            input: n,
                            expected: n,
                        })),
                        program: (input: number) =>
                            Effect.sync(() => {
                                calls.program++;
                                return input;
                            }),
                        evaluations: {
                            first: counted('first'),
                            second: counted('second'),
                        },
                    },
                    {concurrency: 3},
                ).pipe(Stream.runCollect);
                t.expect({
                    calls,
                    results: results.map(({caseIndex, evaluation}) => [
                        caseIndex,
                        evaluation,
                    ]),
                }).toEqual({
                    calls: {program: 3, first: 3, second: 3},
                    results: [
                        [0, 'first'],
                        [0, 'second'],
                        [1, 'first'],
                        [1, 'second'],
                        [2, 'first'],
                        [2, 'second'],
                    ],
                });
            }),
    );

    t.it.effect('starts an evaluation only after the one before it ends', () =>
        Effect.gen(function* () {
            const firstStarted = yield* Deferred.make<void>();
            const releaseFirst = yield* Deferred.make<void>();
            let secondStarted = false;
            const fiber = yield* Test.execute({
                ...numberSuite,
                testCases: [{input: 1, expected: 1}],
                program: (input: number) => Effect.succeed(input),
                evaluations: {
                    first: {
                        ...answer,
                        evaluate: (output: number, expected: number) =>
                            Deferred.succeed(firstStarted, undefined).pipe(
                                Effect.andThen(Deferred.await(releaseFirst)),
                                Effect.andThen(
                                    answer.evaluate(output, expected),
                                ),
                            ),
                    },
                    second: {
                        ...answer,
                        evaluate: (output: number, expected: number) =>
                            Effect.suspend(() => {
                                secondStarted = true;
                                return answer.evaluate(output, expected);
                            }),
                    },
                },
            }).pipe(Stream.runCollect, Effect.forkChild);
            yield* Deferred.await(firstStarted);
            // Give a concurrently started evaluation the chance to run.
            yield* Effect.repeat(Effect.yieldNow, {times: 10});
            const startedWhileHeld = secondStarted;
            yield* Deferred.succeed(releaseFirst, undefined);
            const results = yield* Fiber.join(fiber);
            t.expect({
                startedWhileHeld,
                evaluations: results.map(({evaluation}) => evaluation),
            }).toEqual({
                startedWhileHeld: false,
                evaluations: ['first', 'second'],
            });
        }),
    );

    t.it.effect(
        'fails with the error of an evaluate without emitting any result of that case or starting later evaluations',
        () =>
            Effect.gen(function* () {
                const failure = {_tag: 'JudgeUnavailable'} as const;
                const emitted: Array<readonly [number, string]> = [];
                const thirdOutputs: number[] = [];
                const error = yield* Test.execute({
                    ...numberSuite,
                    testCases: [
                        {input: 1, expected: 1},
                        {input: 2, expected: 2},
                    ],
                    program: (input: number) => Effect.succeed(input),
                    evaluations: {
                        first: answer,
                        second: {
                            ...answer,
                            evaluate: (output: number, expected: number) =>
                                output === 2
                                    ? Effect.fail(failure)
                                    : answer.evaluate(output, expected),
                        },
                        third: {
                            ...answer,
                            evaluate: (output: number, expected: number) =>
                                Effect.suspend(() => {
                                    thirdOutputs.push(output);
                                    return answer.evaluate(output, expected);
                                }),
                        },
                    },
                }).pipe(
                    Stream.tap(({caseIndex, evaluation}) =>
                        Effect.sync(() => {
                            emitted.push([caseIndex, evaluation]);
                        }),
                    ),
                    Stream.runDrain,
                    Effect.flip,
                );
                t.expect({error, emitted, thirdOutputs}).toEqual({
                    error: failure,
                    emitted: [
                        [0, 'first'],
                        [0, 'second'],
                        [0, 'third'],
                    ],
                    thirdOutputs: [1],
                });
            }),
    );

    t.it.effect.each([
        {problem: 'no evaluations', evaluations: {}},
        {problem: 'an empty evaluation name', evaluations: {'': answer}},
        {
            problem: 'a comma in an evaluation name',
            evaluations: {'quality,latency': answer},
        },
        {
            problem: 'an empty aggregate name',
            evaluations: {
                answer: {
                    ...answer,
                    aggregates: [
                        Aggregate.make({
                            name: '',
                            initial: () => 0,
                            step: n => n,
                            finish: n => Option.some(n),
                        }),
                    ],
                },
            },
        },
        {
            problem: 'no aggregates',
            evaluations: {answer: {...answer, aggregates: []}},
        },
        {
            problem: 'a repeated aggregate name',
            evaluations: {
                answer: {
                    ...answer,
                    aggregates: [Classify.precision(), Classify.precision()],
                },
            },
        },
        {
            problem: 'one label with two valences',
            evaluations: {
                answer: {
                    ...answer,
                    aggregates: [
                        Label.count({label: 'refused', valence: NEGATIVE}),
                        Label.share({label: 'refused', valence: POSITIVE}),
                    ],
                },
            },
        },
        {
            problem: 'an empty evaluation unit',
            evaluations: {answer: {...answer, unit: ''}},
        },
        {
            problem: 'an empty aggregate unit',
            evaluations: {
                answer: {
                    ...answer,
                    aggregates: [{...Measure.mean(), unit: ''}],
                },
            },
        },
        {
            problem: 'an empty evaluation description',
            evaluations: {answer: {...answer, description: ''}},
        },
        {
            problem: 'an empty aggregate description',
            evaluations: {
                answer: {
                    ...answer,
                    aggregates: [Measure.mean({description: ''})],
                },
            },
        },
    ])(
        'dies for $problem before consuming cases or aggregating',
        ({evaluations}) =>
            Effect.gen(function* () {
                let cases = 0;
                let programs = 0;
                const suite = {
                    ...numberSuite,
                    testCases: Stream.fromEffect(
                        Effect.sync(() => {
                            cases++;
                            return {input: 1, expected: 1};
                        }),
                    ),
                    program: (input: number) =>
                        Effect.sync(() => {
                            programs++;
                            return input;
                        }),
                    evaluations,
                };
                // JavaScript callers can supply invalid evaluations.
                const untypedAll = Test.execute as (
                    suite: unknown,
                ) => Stream.Stream<unknown, unknown>;
                const untypedAggregation = Test.makeRunStats as (
                    suite: unknown,
                ) => Effect.Effect<unknown>;
                const all = yield* untypedAll(suite).pipe(
                    Stream.runDrain,
                    Effect.exit,
                );
                const aggregation = yield* Effect.exit(
                    untypedAggregation(suite),
                );
                t.expect({
                    all: Exit.hasDies(all),
                    aggregation: Exit.hasDies(aggregation),
                    cases,
                    programs,
                }).toEqual({
                    all: true,
                    aggregation: true,
                    cases: 0,
                    programs: 0,
                });
            }),
    );

    t.it.effect(
        'reordering evaluations keeps result identities and follows the declared order',
        () =>
            Effect.gen(function* () {
                const suite = {
                    ...numberSuite,
                    testCases: [{input: 1, expected: 1}],
                    program: (input: number) => Effect.succeed(input),
                    evaluations: {first: answer, second: answer},
                };
                const first = yield* Test.execute(suite).pipe(
                    Stream.runCollect,
                );
                const second = yield* Test.execute({
                    ...suite,
                    evaluations: {second: answer, first: answer},
                }).pipe(Stream.runCollect);
                t.expect(
                    second.map(({evaluation, id}) => ({evaluation, id})),
                ).toEqual(
                    first
                        .map(({evaluation, id}) => ({evaluation, id}))
                        .reverse(),
                );
            }),
    );

    t.it.effect('preserves inference failures without evaluating', () =>
        Effect.gen(function* () {
            const failure = {_tag: 'InferenceError'} as const;
            let evaluations = 0;
            const result = yield* Test.execute({
                ...numberSuite,
                testCases: [{input: 1, expected: 1}],
                program: (_input: number) => Effect.fail(failure),
                evaluations: {
                    answer: {
                        ...answer,
                        evaluate: (output: number, expected: number) => {
                            evaluations++;
                            return answer.evaluate(output, expected);
                        },
                    },
                },
            }).pipe(Stream.runCollect, Effect.result);
            t.expect({result, evaluations}).toEqual({
                result: Result.fail(failure),
                evaluations: 0,
            });
        }),
    );

    t.it.effect(
        'evaluates an output returned by the user after handling a tagged error',
        () =>
            Effect.gen(function* () {
                class TimedOut extends Schema.TaggedError<
                    TimedOut,
                    {readonly brand: unique symbol}
                >()('TimedOut', {}) {}
                const Output = Schema.Union([
                    Schema.TaggedStruct('Answer', {value: Schema.Finite}),
                    Schema.TaggedStruct('Timeout', {}),
                ]);
                const output = {_tag: 'Timeout'} as const;
                const evaluated: (typeof Output.Type)[] = [];
                const results = yield* Test.execute({
                    ...numberSuite,
                    testCases: [{input: 1, expected: 1}],
                    program: (_input: number) =>
                        Effect.fail(new TimedOut()).pipe(
                            Effect.catchTag('TimedOut', () =>
                                Effect.succeed(output),
                            ),
                        ),
                    evaluations: {
                        answer: {
                            schemas: {actual: Output, expected: Schema.Finite},
                            evaluate: (actual, expected) =>
                                Effect.sync(() => {
                                    evaluated.push(actual);
                                    return {
                                        actual,
                                        expected,
                                        label: 'failure-timeout',
                                    };
                                }),
                            aggregates: [
                                Label.count({label: 'failure-timeout'}),
                            ],
                        },
                    },
                }).pipe(Stream.runCollect);
                t.expect({
                    evaluated,
                    results: results.map(({actual, label}) => ({
                        actual,
                        label,
                    })),
                }).toEqual({
                    evaluated: [output],
                    results: [{actual: output, label: 'failure-timeout'}],
                });
            }),
    );
});

t.describe('saved run comparison', () => {
    t.it.effect(
        'matches case and evaluation, compares decoded values, and includes added and removed results in saved order',
        () =>
            Effect.gen(function* () {
                const Value = Schema.Finite.pipe(
                    Schema.overrideToEquivalence(
                        () => (a, b) => Math.abs(a) === Math.abs(b),
                    ),
                );
                const suite = {
                    schemas: {testCase: {input: Schema.Finite}},
                    evaluations: Object.fromEntries(
                        [
                            'equal',
                            'actual',
                            'expected',
                            'removed',
                            'label',
                            'added',
                        ].map(name => [
                            name,
                            {schemas: {actual: Value, expected: Value}},
                        ]),
                    ),
                };
                const fromResults = [
                    ...['equal', 'actual', 'expected', 'removed'].map(
                        evaluation => mkResult({input: 1, evaluation}),
                    ),
                    mkResult({input: 2, evaluation: 'label', caseIndex: 1}),
                    mkResult({input: 3, evaluation: 'equal', caseIndex: 2}),
                ];
                const toResults: TestResult<number, number, number>[] = [
                    {
                        ...fromResults[4],
                        id: 'changed-label',
                        label: 'FP',
                        caseIndex: 0,
                    },
                    mkResult({input: 4, evaluation: 'equal', caseIndex: 1}),
                    {
                        ...fromResults[0],
                        id: 'equivalent-values',
                        actual: -1,
                        expected: -1,
                        tags: ['new-tag'],
                        caseIndex: 2,
                    },
                    {
                        ...fromResults[1],
                        id: 'changed-actual',
                        actual: 2,
                        caseIndex: 2,
                    },
                    {
                        ...fromResults[2],
                        id: 'changed-expected',
                        expected: 3,
                        caseIndex: 2,
                    },
                    mkResult({input: 1, evaluation: 'added', caseIndex: 2}),
                ];
                const from = yield* saveRun(
                    {suite: 'comparison', variant: 'A'},
                    fromResults,
                    suite,
                );
                const to = yield* saveRun(
                    {suite: 'comparison', variant: 'B'},
                    toResults.toReversed(),
                    suite,
                );
                const comparisons = yield* Test.compareRuns({
                    from,
                    to,
                    suite,
                }).pipe(Stream.runCollect);
                t.expect(comparisons).toEqual([
                    {
                        _tag: 'Matched',
                        from: fromResults[4],
                        to: toResults[0],
                        changed: true,
                    },
                    {_tag: 'OnlyTo', to: toResults[1]},
                    {
                        _tag: 'Matched',
                        from: fromResults[0],
                        to: toResults[2],
                        changed: false,
                    },
                    {
                        _tag: 'Matched',
                        from: fromResults[1],
                        to: toResults[3],
                        changed: true,
                    },
                    {
                        _tag: 'Matched',
                        from: fromResults[2],
                        to: toResults[4],
                        changed: true,
                    },
                    {_tag: 'OnlyTo', to: toResults[5]},
                    {_tag: 'OnlyFrom', from: fromResults[3]},
                    {_tag: 'OnlyFrom', from: fromResults[5]},
                ]);
                t.expect(
                    yield* Test.compareRuns({from, to: from, suite}).pipe(
                        Stream.runCollect,
                    ),
                ).toEqual(
                    fromResults.map(result => ({
                        _tag: 'Matched',
                        from: result,
                        to: result,
                        changed: false,
                    })),
                );
            }).pipe(Effect.provide(TestRepository.TestLayer)),
    );

    t.it.effect('keeps additions and removals across result batches', () =>
        Effect.gen(function* () {
            const rows = Array.from({length: 125}, (_, index) =>
                mkResult({input: index, caseIndex: index}),
            );
            const from = yield* saveRun(
                {suite: 'batches', variant: 'A'},
                rows.slice(0, 110),
                numberSuite,
            );
            const to = yield* saveRun(
                {suite: 'batches', variant: 'B'},
                rows
                    .slice(50)
                    .filter(({input}) => input !== 70 && input !== 105),
                numberSuite,
            );
            const comparisons = yield* Test.compareRuns({
                from,
                to,
                suite: numberSuite,
            }).pipe(Stream.runCollect);
            t.expect(comparisons).toEqual([
                ...rows
                    .slice(50, 110)
                    .filter(({input}) => input !== 70 && input !== 105)
                    .map(result => ({
                        _tag: 'Matched',
                        from: result,
                        to: result,
                        changed: false,
                    })),
                ...rows.slice(110).map(to => ({_tag: 'OnlyTo', to})),
                ...[...rows.slice(0, 50), rows[70], rows[105]].map(from => ({
                    _tag: 'OnlyFrom',
                    from,
                })),
            ]);
        }).pipe(Effect.provide(TestRepository.TestLayer)),
    );

    type Outcome = {label: string; measure?: number};

    t.it.effect.each<{
        change: string;
        from: Outcome;
        to: Outcome;
        changed: boolean;
    }>([
        {
            change: 'nothing',
            from: {label: 'TP'},
            to: {label: 'TP'},
            changed: false,
        },
        {
            change: 'nothing, with a measure',
            from: {label: 'TP', measure: 1},
            to: {label: 'TP', measure: 1},
            changed: false,
        },
        {
            change: 'only the measure',
            from: {label: 'TP', measure: 1},
            to: {label: 'TP', measure: 2},
            changed: true,
        },
        {
            change: 'a measure that appears',
            from: {label: 'TP'},
            to: {label: 'TP', measure: 0},
            changed: true,
        },
        {
            change: 'the label',
            from: {label: 'TP'},
            to: {label: 'failure-timeout'},
            changed: true,
        },
        {
            change: 'a custom label',
            from: {label: 'failure-timeout'},
            to: {label: 'failure-unavailable'},
            changed: true,
        },
    ])(
        'marks a match as changed in the result and its ID for $change',
        ({from, to, changed}) =>
            Effect.gen(function* () {
                const save = Effect.fnUntraced(function* (
                    variant: string,
                    {label, measure}: Outcome,
                ) {
                    const suite = {
                        ...numberSuite,
                        testCases: [{input: 1, expected: 1}],
                        program: (input: number) => Effect.succeed(input),
                        evaluations: {
                            answer: {
                                ...answer,
                                evaluate: (actual: number, expected: number) =>
                                    Effect.succeed({
                                        actual,
                                        expected,
                                        label,
                                        measure,
                                    }),
                            },
                        },
                    };
                    const results = yield* Test.execute(suite).pipe(
                        Stream.runCollect,
                    );
                    return yield* saveRun(
                        {suite: 'measure-comparison', variant},
                        results,
                        suite,
                    );
                });
                const rows = yield* Test.compareRuns({
                    from: yield* save('A', from),
                    to: yield* save('B', to),
                    suite: numberSuite,
                }).pipe(Stream.runCollect);
                t.expect(
                    rows.map(row =>
                        row._tag === 'Matched'
                            ? {
                                  changed: row.changed,
                                  idChanged: row.from.id !== row.to.id,
                              }
                            : row._tag,
                    ),
                ).toEqual([{changed, idChanged: changed}]);
            }).pipe(Effect.provide(TestRepository.TestLayer)),
    );
});

t.it.effect(
    'compares and summarizes different stores with the same numeric run ID',
    () =>
        Effect.gen(function* () {
            const repository = yield* TestRepository;
            const cachedResult = mkResult({input: 1});
            const snapshotResult = mkResult({input: 1, actual: 2, label: 'FP'});
            const cache = yield* saveRun(
                {suite: 'store-routing', variant: 'A'},
                [cachedResult],
                numberSuite,
            );
            const otherCache = yield* saveRun(
                {suite: 'store-routing', variant: 'B'},
                [snapshotResult],
                numberSuite,
            );
            const [snapshot] = yield* repository.commitTestRuns([otherCache]);
            t.expect(cache.id).toBe(snapshot.id);
            const comparisons = yield* Test.compareRuns({
                from: snapshot,
                to: cache,
                suite: numberSuite,
            }).pipe(Stream.runCollect);
            const summaries = yield* Effect.forEach([cache, snapshot], run =>
                Test.computeRunStats({run, suite: numberSuite}),
            );
            t.expect({comparisons, summaries: summaries.map(view)}).toEqual({
                comparisons: [
                    {
                        _tag: 'Matched',
                        from: snapshotResult,
                        to: cachedResult,
                        changed: true,
                    },
                ],
                summaries: [1, 0].map(tp => [
                    {
                        evaluation: 'answer',
                        cases: 1,
                        aggregates: [
                            {
                                name: 'count:TP',
                                valence: POSITIVE,
                                value: Option.some(tp),
                            },
                        ],
                    },
                ]),
            });
        }).pipe(Effect.provide(TestRepository.TestLayer)),
);

t.describe('saved run summaries', () => {
    const measures: Test.Evaluation<number, number, number, number> = {
        ...answer,
        aggregates: [Measure.count(), Measure.median()],
    };

    t.it.effect(
        'gives each evaluation its own values, and a tag predicate changes both',
        () =>
            Effect.gen(function* () {
                const error: Test.Evaluation<number, number, number, number> = {
                    schemas: numberValues,
                    valence: NEGATIVE,
                    evaluate: (output, expected) =>
                        Effect.succeed({
                            actual: output,
                            expected,
                            label: 'TP',
                            measure: Math.abs(output - expected),
                        }),
                    aggregates: [Measure.median(), Measure.max()],
                };
                const suite = {
                    ...numberSuite,
                    testCases: [
                        {input: 1, expected: 1, tags: ['a']},
                        {input: 2, expected: 3, tags: ['b']},
                        {input: 3, expected: 3, tags: ['a']},
                        {input: 4, expected: 8, tags: ['b']},
                    ],
                    program: (input: number) => Effect.succeed(input),
                    evaluations: {answer, error},
                };
                const results = yield* Test.execute(suite).pipe(
                    Stream.runCollect,
                );
                const run = yield* saveRun(
                    {suite: 'summary', variant: 'A'},
                    results,
                    suite,
                );
                const all = yield* Test.computeRunStats({run, suite});
                const tagged = yield* Test.computeRunStats({
                    run,
                    suite,
                    predicate: result => result.tags.includes('b'),
                });
                const summary = (
                    cases: number,
                    tp: number,
                    median: number,
                    max: number,
                ) => [
                    {
                        evaluation: 'answer',
                        cases,
                        aggregates: [
                            {
                                name: 'count:TP',
                                valence: POSITIVE,
                                value: Option.some(tp),
                            },
                        ],
                    },
                    {
                        evaluation: 'error',
                        cases,
                        aggregates: [
                            {
                                name: 'median',
                                valence: NEGATIVE,
                                value: Option.some(median),
                            },
                            {
                                name: 'max',
                                valence: NEGATIVE,
                                value: Option.some(max),
                            },
                        ],
                    },
                ];
                t.expect([view(all), view(tagged)]).toEqual([
                    summary(4, 2, 0.5, 4),
                    summary(2, 0, 2.5, 4),
                ]);
            }).pipe(Effect.provide(TestRepository.TestLayer)),
    );

    t.it.effect(
        'keeps separate state when two evaluations use one aggregate value',
        () =>
            Effect.gen(function* () {
                const shared = Measure.max();
                const scaled = (
                    factor: number,
                ): Test.Evaluation<number, number, number, number> => ({
                    ...answer,
                    evaluate: (output, expected) =>
                        Effect.succeed({
                            actual: output,
                            expected,
                            label: 'TP',
                            measure: output * factor,
                        }),
                    aggregates: [shared],
                });
                const suite = {
                    ...numberSuite,
                    testCases: [1, 2, 3].map(n => ({input: n, expected: n})),
                    program: (input: number) => Effect.succeed(input),
                    evaluations: {low: scaled(1), high: scaled(10)},
                };
                const stats = yield* Test.makeRunStats(suite);
                yield* Test.execute(suite).pipe(
                    Stream.runForEach(result =>
                        Effect.sync(() => stats.add(result)),
                    ),
                );
                t.expect(view(stats.finish())).toEqual(
                    [
                        {evaluation: 'low', max: 3},
                        {evaluation: 'high', max: 30},
                    ].map(({evaluation, max}) => ({
                        evaluation,
                        cases: 3,
                        aggregates: [
                            {
                                name: 'max',
                                valence: NEUTRAL,
                                value: Option.some(max),
                            },
                        ],
                    })),
                );
            }),
    );

    t.it.effect.each([
        {groupBy: undefined, groups: [[{_tag: 'All'}, 4, 4]]},
        {
            groupBy: 'tag',
            groups: [
                [{_tag: 'All'}, 4, 4],
                [{_tag: 'Tag', tag: 'enterprise'}, 2, 2],
                [{_tag: 'Tag', tag: 'de'}, 3, 3],
                [{_tag: 'Tag', tag: 'smb'}, 1, 5],
                [{_tag: 'Untagged'}, 1, 7],
            ],
        },
        {
            groupBy: 'tag-set',
            groups: [
                [{_tag: 'All'}, 4, 4],
                [{_tag: 'TagSet', tags: ['de', 'enterprise']}, 2, 2],
                [{_tag: 'TagSet', tags: ['de', 'smb']}, 1, 5],
                [{_tag: 'Untagged'}, 1, 7],
            ],
        },
    ] as const)('groups stats by $groupBy', ({groupBy, groups}) =>
        Effect.gen(function* () {
            const stats = yield* Test.makeRunStats(
                {
                    ...numberSuite,
                    evaluations: {
                        answer: {...answer, aggregates: [Measure.mean()]},
                    },
                },
                {groupBy},
            );
            const cases: ReadonlyArray<[ReadonlyArray<string>, number]> = [
                [['enterprise', 'de'], 1],
                [['de', 'enterprise'], 3],
                [['smb', 'de', 'de'], 5],
                [[], 7],
            ];
            for (const [caseIndex, [tags, measure]] of cases.entries()) {
                stats.add({
                    ...mkResult({input: caseIndex, caseIndex}),
                    evaluation: 'answer',
                    tags,
                    measure,
                });
            }
            t.expect(
                stats.finish().map(({group, cases, aggregates}) => ({
                    group,
                    cases,
                    mean: aggregates[0].value,
                })),
            ).toEqual(
                groups.map(([group, cases, mean]) => ({
                    group,
                    cases,
                    mean: Option.some(mean),
                })),
            );
        }),
    );

    t.it.effect(
        'gives evaluations without results zero cases in an older run and in an empty run',
        () =>
            Effect.gen(function* () {
                const older = {
                    ...numberSuite,
                    testCases: [{input: 1, expected: 1}],
                    program: (input: number) => Effect.succeed(input),
                };
                const suite = {...older, evaluations: {answer, measures}};
                const olderRun = yield* saveRun(
                    {suite: 'added-evaluation', variant: 'A'},
                    yield* Test.execute(older).pipe(Stream.runCollect),
                    older,
                );
                const emptyRun = yield* saveRun(
                    {suite: 'added-evaluation', variant: 'B'},
                    [],
                    suite,
                );
                const summaries = yield* Effect.forEach(
                    [olderRun, emptyRun],
                    run => Test.computeRunStats({run, suite}),
                );
                const noMeasures = {
                    evaluation: 'measures',
                    cases: 0,
                    aggregates: [
                        {
                            name: 'count',
                            valence: NEUTRAL,
                            value: Option.some(0),
                        },
                        {
                            name: 'median',
                            valence: NEUTRAL,
                            value: Option.none(),
                        },
                    ],
                };
                t.expect({
                    summaries: summaries.map(view),
                    emptyComparison: yield* Test.compareRuns({
                        from: emptyRun,
                        to: emptyRun,
                        suite,
                    }).pipe(Stream.runCollect),
                }).toEqual({
                    summaries: [1, 0].map(cases => [
                        {
                            evaluation: 'answer',
                            cases,
                            aggregates: [
                                {
                                    name: 'count:TP',
                                    valence: POSITIVE,
                                    value: Option.some(cases),
                                },
                            ],
                        },
                        noMeasures,
                    ]),
                    emptyComparison: [],
                });
            }).pipe(Effect.provide(TestRepository.TestLayer)),
    );

    t.it.effect.each(['Running', 'Failed'] as const)(
        'checks the saved %s state even when callers supply Complete metadata',
        state =>
            Effect.gen(function* () {
                const repository = yield* TestRepository;
                const complete = yield* saveRun(
                    {suite: 'complete', variant: 'A'},
                    [],
                    numberSuite,
                );
                const check = (saved: TestRun) =>
                    Effect.gen(function* () {
                        const run = TestRun.make({
                            store: saved.store,
                            id: saved.id,
                            suite: saved.suite,
                            variant: saved.variant,
                            state: 'Complete',
                        });
                        const summary = yield* Test.computeRunStats({
                            run,
                            suite: numberSuite,
                        }).pipe(Effect.flip);
                        const from = yield* Test.compareRuns({
                            from: run,
                            to: complete,
                            suite: numberSuite,
                        }).pipe(Stream.runDrain, Effect.flip);
                        const to = yield* Test.compareRuns({
                            from: complete,
                            to: run,
                            suite: numberSuite,
                        }).pipe(Stream.runDrain, Effect.flip);
                        t.expect([summary, from, to]).toMatchObject(
                            Array.from({length: 3}, () => ({
                                _tag: 'TestRunIncomplete',
                                runId: saved.id,
                                suite: saved.suite,
                                variant: saved.variant,
                            })),
                        );
                    });
                if (state === 'Running') {
                    yield* repository.withTestRun(
                        {suite: 'incomplete', variant: 'A'},
                        check,
                    );
                } else {
                    yield* repository
                        .withTestRun({suite: 'incomplete', variant: 'A'}, () =>
                            Effect.fail('failed'),
                        )
                        .pipe(Effect.flip);
                    const failed = Option.getOrThrow(
                        yield* repository.getLatestTestRun({
                            suite: 'incomplete',
                            variant: 'A',
                        }),
                    );
                    yield* check(failed);
                }
            }).pipe(Effect.provide(TestRepository.TestLayer)),
    );
});
