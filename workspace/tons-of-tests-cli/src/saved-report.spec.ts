import * as PT from '@creative-introvert/tons-of-tests';
import {NodeCrypto, NodeServices} from '@effect/platform-node';
import {expect, it} from '@effect/vitest';
import colors from 'ansi-colors';
import {
    Console,
    Effect,
    FileSystem,
    Layer,
    Option,
    Schema,
    SchemaTransformation,
    Sink,
    Stdio,
    Stream,
} from 'effect';

import {RunReference} from './common.js';
import {prepareSavedReport, resolveRun} from './test-run.js';
import {effectNoDeps} from './index.js';

const services = Layer.merge(
    PT.TestRepository.TestRepository.TestLayer,
    NodeServices.layer,
);
const Score = Schema.Finite.pipe(
    Schema.decodeTo(
        Schema.Finite,
        SchemaTransformation.transform({
            decode: value => value + 1_000,
            encode: value => value - 1_000,
        }),
    ),
);
const Value = Schema.Struct({
    amount: Schema.BigInt,
    at: Schema.Date,
    score: Score,
});
const schemas = {testCase: {input: Value, expected: Value}};
const valueEvaluation = {
    schemas: {actual: Value, expected: Value},
    evaluate: (output: typeof Value.Type, expected: typeof Value.Type) =>
        Effect.succeed({actual: output, expected, label: 'TP'}),
    aggregates: [
        PT.Label.count({label: 'TP'}),
        PT.Label.count({label: 'FP'}),
    ] as const,
};
const evaluations = {primary: valueEvaluation, detail: valueEvaluation};
const firstAmount = 9_007_199_254_740_993n;

/** Summaries as plain values; `format` functions don't compare by value. */
const view = (summaries: ReadonlyArray<PT.Test.EvaluationStats>) =>
    summaries.map(({evaluation, cases, aggregates}) => ({
        evaluation,
        cases,
        aggregates: Object.fromEntries(
            aggregates.map(({name, value}) => [
                name,
                Option.getOrUndefined(value),
            ]),
        ),
    }));

it.effect(
    'compares rich saved runs across batches without executing or changing baselines',
    () =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            const suite = {schemas, evaluations};
            const makeResults = (
                side: 'from' | 'to',
            ): PT.Test.TestResult<
                typeof Value.Type,
                typeof Value.Type,
                typeof Value.Type
            >[] =>
                Array.from({length: 60}, (_, caseIndex) => {
                    const index = caseIndex + (side === 'to' ? 1 : 0);
                    const input = {
                        amount: firstAmount + BigInt(index),
                        at: new Date(Date.UTC(2026, 0, 1) + index * 86_400_000),
                        score: 1_000 + index,
                    };
                    return ['primary', 'detail'].map(evaluation => {
                        const failed =
                            (side === 'to' &&
                                index < 60 &&
                                evaluation === 'primary') ||
                            (side === 'from' && index === 0);
                        const label: PT.Label.Label = failed ? 'FP' : 'TP';
                        return {
                            id: `${side}:${index}:${evaluation}`,
                            caseHash: `case:${index}`,
                            evaluation,
                            caseIndex,
                            input,
                            actual: {
                                ...input,
                                amount: input.amount + (failed ? 1n : 0n),
                            },
                            expected: input,
                            label,
                            tags:
                                side === 'to' || index === 0
                                    ? ['visible']
                                    : ['old'],
                        };
                    });
                }).flat();
            const {run: cachedFrom} = yield* repository.withTestRun(
                {suite: 'reader-suite', variant: 'A'},
                run =>
                    repository.insertTestResults(
                        makeResults('from'),
                        run,
                        suite,
                    ),
            );
            const {run: cachedTo} = yield* repository.withTestRun(
                {suite: 'reader-suite', variant: 'B'},
                run =>
                    repository.insertTestResults(makeResults('to'), run, suite),
            );
            const [savedFrom, savedTo] = yield* repository.commitTestRuns([
                cachedFrom,
                cachedTo,
            ]);
            let calls = 0;
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'reader-suite',
                    schemas,
                    evaluations,
                    testCases: [],
                    program: (input: typeof Value.Type) =>
                        Effect.sync(() => {
                            calls++;
                            return input;
                        }),
                },
            };
            const from = yield* resolveRun(
                config.testSuite.name,
                yield* Schema.decodeEffect(RunReference)(`run:${savedFrom.id}`),
            );
            const to = yield* resolveRun(
                config.testSuite.name,
                yield* Schema.decodeEffect(RunReference)(`run:${savedTo.id}`),
            );
            const snapshot = Effect.gen(function* () {
                return {
                    runs: yield* repository.listTestRuns({
                        suite: 'reader-suite',
                        limit: 100,
                    }),
                    baselines: [
                        yield* repository.getBaselineTestRun(from),
                        yield* repository.getBaselineTestRun(to),
                    ],
                    results: [
                        yield* repository
                            .getTestResultsStream(from, suite)
                            .pipe(Stream.runCollect),
                        yield* repository
                            .getTestResultsStream(to, suite)
                            .pipe(Stream.runCollect),
                    ],
                };
            });
            const before = yield* snapshot;
            const report = yield* prepareSavedReport({
                config,
                from,
                to,
                orTags: Option.some(['visible']),
            });
            const chunks = yield* report.chunks.pipe(Stream.runCollect);
            const output = chunks.join('');
            // Aggregates cover all filtered results, including unchanged ones.
            expect({
                count: report.count,
                after: view(report.toStats),
                before: view(Option.getOrThrow(report.fromStats)),
            }).toEqual({
                count: 63,
                after: [
                    {
                        evaluation: 'primary',
                        cases: 60,
                        aggregates: {'count:TP': 1, 'count:FP': 59},
                    },
                    {
                        evaluation: 'detail',
                        cases: 60,
                        aggregates: {'count:TP': 60, 'count:FP': 0},
                    },
                ],
                before: [
                    {
                        evaluation: 'primary',
                        cases: 1,
                        aggregates: {'count:TP': 0, 'count:FP': 1},
                    },
                    {
                        evaluation: 'detail',
                        cases: 1,
                        aggregates: {'count:TP': 0, 'count:FP': 1},
                    },
                ],
            });
            expect(
                chunks.flatMap(chunk =>
                    Array.from(
                        chunk.matchAll(/\b(changed|added|removed)\b/g),
                        match => match[1],
                    ),
                ),
            ).toEqual([
                ...Array.from({length: 59}, () => 'changed'),
                'added',
                'added',
                'removed',
                'removed',
            ]);
            expect(output).toContain(`from: reader-suite / A / run:${from.id}`);
            expect(output).toContain(`to: reader-suite / B / run:${to.id}`);
            expect(output).toContain('"9007199254741053"');
            expect(output).toContain('"2026-01-01T00:00:00.000Z"');
            expect(output).toContain('"2026-03-02T00:00:00.000Z"');
            expect(output).toContain('"score": 60');
            expect(output).not.toContain('"score": 1060');

            const decoded = {rows: 0, bigint: 0, dates: 0, scores: 0};
            const comparisons = PT.Test.compareRuns({from, to, suite}).pipe(
                Stream.filter(row => {
                    const result = row._tag === 'OnlyFrom' ? row.from : row.to;
                    decoded.rows++;
                    if (typeof result.input.amount === 'bigint') {
                        decoded.bigint++;
                    }
                    if (result.input.at instanceof Date) decoded.dates++;
                    if (result.input.score >= 1_000) decoded.scores++;
                    return (
                        result.input.amount >= firstAmount &&
                        result.input.score >= 1_000 &&
                        (row._tag !== 'Matched' || row.changed)
                    );
                }),
            );
            const direct = yield* PT.Show.prepareComparison(comparisons, {
                from: Option.some(from),
                to,
                suite: config.testSuite,
            });
            expect({
                decoded,
                count: direct.count,
                output: (yield* direct.chunks.pipe(Stream.runCollect)).join(''),
                calls,
                saved: yield* snapshot,
            }).toEqual({
                decoded: {rows: 122, bigint: 122, dates: 122, scores: 122},
                count: 63,
                output,
                calls: 0,
                saved: before,
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect('renders a saved added row whose input is null', () =>
    Effect.gen(function* () {
        const repository = yield* PT.TestRepository.TestRepository;
        const suite = {
            name: 'null-input',
            schemas: {testCase: {input: Schema.Null}},
            evaluations: {
                'null-input': {
                    schemas: {actual: Schema.Finite, expected: Schema.Finite},
                    evaluate: (output: number, expected: number) =>
                        Effect.succeed({actual: output, expected, label: 'TP'}),
                    aggregates: [PT.Classify.precision()] as const,
                },
            },
        };
        const result: PT.Test.TestResult<null, number, number> = {
            id: 'added-null',
            caseHash: 'null-case',
            evaluation: 'null-input',
            caseIndex: 0,
            input: null,
            actual: 1,
            expected: 1,
            label: 'TP',
            tags: [],
        };
        const {run: cachedFrom} = yield* repository.withTestRun(
            {suite: 'empty-source', variant: 'A'},
            () => Effect.void,
        );
        const {run: cachedTo} = yield* repository.withTestRun(
            {suite: 'null-target', variant: 'B'},
            run => repository.insertTestResult(result, run, suite),
        );
        const [from, to] = yield* repository.commitTestRuns([
            cachedFrom,
            cachedTo,
        ]);
        const report = yield* PT.Show.prepareComparison(
            PT.Test.compareRuns({from, to, suite}),
            {from: Option.some(from), to, suite},
        );
        const output = (yield* report.chunks.pipe(Stream.runCollect)).join('');
        expect(report.count).toBe(1);
        expect(output).toContain('added');
        expect(
            colors
                .unstyle(output)
                .split('\n')
                .filter(line => line.includes('null-input'))
                .map(line => line.split('│')[4].trim()),
        ).toEqual(['null']);
        expect(output).toContain(`from: empty-source / A / run:${from.id}`);
        expect(output).toContain(`to: null-target / B / run:${to.id}`);
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect.each(['from', 'to'] as const)(
    'fails rendering on the %s side and removes its temporary file',
    side =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            const fs = yield* FileSystem.FileSystem;
            const files: string[] = [];
            const number = {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output: number, expected: number) =>
                    Effect.succeed({actual: output, expected, label: 'TP'}),
                aggregates: [PT.Classify.precision()] as const,
            };
            const suite = {
                name: 'codec-suite',
                schemas: {testCase: {input: Schema.Finite}},
                evaluations: {number},
            };
            const makeResults = (
                current: 'from' | 'to',
            ): PT.Test.TestResult<number, number, number>[] =>
                [0, 1].map(caseIndex => ({
                    id: `${current}:${caseIndex}`,
                    caseHash: `case:${caseIndex}`,
                    evaluation: 'number',
                    caseIndex,
                    input: caseIndex,
                    actual:
                        current === side && caseIndex === 1 ? -1 : caseIndex,
                    expected: caseIndex,
                    label: 'TP',
                    tags: [],
                }));
            const {run: cachedFrom} = yield* repository.withTestRun(
                {suite: 'codec-suite', variant: 'A'},
                run =>
                    repository.insertTestResults(
                        makeResults('from'),
                        run,
                        suite,
                    ),
            );
            const {run: cachedTo} = yield* repository.withTestRun(
                {suite: 'codec-suite', variant: 'B'},
                run =>
                    repository.insertTestResults(makeResults('to'), run, suite),
            );
            const [from, to] = yield* repository.commitTestRuns([
                cachedFrom,
                cachedTo,
            ]);
            const NonNegative = Schema.Finite.check(
                Schema.makeFilter(value => value >= 0),
            );
            const error = yield* PT.Show.prepareComparison(
                PT.Test.compareRuns({from, to, suite}),
                {
                    from: Option.some(from),
                    to,
                    suite: {
                        ...suite,
                        evaluations: {
                            number: {
                                ...number,
                                schemas: {
                                    ...number.schemas,
                                    actual: NonNegative,
                                },
                            },
                        },
                    },
                },
            ).pipe(
                Effect.provideService(FileSystem.FileSystem, {
                    ...fs,
                    makeTempFileScoped: options =>
                        fs.makeTempFileScoped(options).pipe(
                            Effect.tap(path =>
                                Effect.sync(() => {
                                    files.push(path);
                                }),
                            ),
                        ),
                }),
                Effect.scoped,
                Effect.flip,
            );
            expect(error).toMatchObject({
                _tag: 'TestValueError',
                suite: 'codec-suite',
                caseNumber: 2,
                evaluation: 'number',
                field: 'evaluation.actual',
                operation: 'encode',
                cause: {_tag: 'SchemaError'},
            });
            expect({
                files: files.length,
                present: yield* Effect.forEach(files, path => fs.exists(path)),
                baselines: [
                    yield* repository.getBaselineTestRun(from),
                    yield* repository.getBaselineTestRun(to),
                ],
                results: [
                    yield* repository
                        .getTestResultsStream(from, suite)
                        .pipe(Stream.runCollect),
                    yield* repository
                        .getTestResultsStream(to, suite)
                        .pipe(Stream.runCollect),
                ],
            }).toEqual({
                files: 1,
                present: [false],
                baselines: [Option.some(from), Option.some(to)],
                results: [makeResults('from'), makeResults('to')],
            });
        }).pipe(Effect.provide(services)),
);

it.effect(
    'current label valences change saved CLI reports without changing snapshot bytes, labels, IDs, or comparisons',
    () =>
        Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const directory = yield* fs.makeTempDirectoryScoped();
            const options = {
                snapshotPath: `${directory}/snapshots.sqlite`,
                cachePath: `${directory}/cache.sqlite`,
                snapshotIdentity: 'label-settings',
            };
            const schemas = {
                testCase: {input: Schema.Finite, expected: Schema.Finite},
            };
            let calls = 0;
            const program = (input: number) =>
                Effect.sync(() => {
                    calls++;
                    return input;
                });
            const answer = (
                labels: Record<number, string>,
                valences: {
                    timeout: PT.Valence.Valence;
                    unavailable: PT.Valence.Valence;
                },
            ) => ({
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output: number, expected: number) =>
                    Effect.succeed({
                        actual: output,
                        expected,
                        label: labels[output] ?? 'TP',
                    }),
                aggregates: [
                    PT.Label.count({
                        label: 'failure-timeout',
                        valence: valences.timeout,
                    }),
                    PT.Label.count({
                        label: 'failure-unavailable',
                        valence: valences.unavailable,
                    }),
                ] as const,
            });
            const negative = {
                timeout: PT.Valence.NEGATIVE,
                unavailable: PT.Valence.NEGATIVE,
            };
            const [from, to] = yield* Effect.gen(function* () {
                const repository = yield* PT.TestRepository.TestRepository;
                const save = (
                    variant: string,
                    labels: Record<number, string>,
                ) => {
                    const suite = {
                        name: 'saved-label-settings',
                        schemas,
                        program,
                        testCases: Object.keys(labels).map(key => ({
                            input: Number(key),
                            expected: Number(key),
                        })),
                        evaluations: {answer: answer(labels, negative)},
                    };
                    return repository.withTestRun(
                        {suite: suite.name, variant},
                        run =>
                            PT.Test.execute(suite).pipe(
                                Stream.runCollect,
                                Effect.flatMap(results =>
                                    repository.insertTestResults(
                                        results,
                                        run,
                                        suite,
                                    ),
                                ),
                            ),
                    );
                };
                const before = yield* save('before', {
                    1: 'failure-timeout',
                    2: 'inconclusive',
                    3: 'removed',
                });
                const after = yield* save('after', {
                    1: 'failure-unavailable',
                    2: 'inconclusive',
                    4: 'added',
                });
                return yield* repository.commitTestRuns([
                    before.run,
                    after.run,
                ]);
            }).pipe(
                Effect.provide(PT.TestRepository.TestRepository.layer(options)),
            );
            const bytes = yield* fs.readFile(options.snapshotPath);
            yield* Effect.gen(function* () {
                const repository = yield* PT.TestRepository.TestRepository;
                const reader = {
                    schemas,
                    evaluations: {answer: answer({}, negative)},
                };
                const stored = Effect.gen(function* () {
                    return {
                        from: yield* repository
                            .getTestResultsStream(from, reader)
                            .pipe(Stream.runCollect),
                        to: yield* repository
                            .getTestResultsStream(to, reader)
                            .pipe(Stream.runCollect),
                        comparisons: yield* PT.Test.compareRuns({
                            from,
                            to,
                            suite: reader,
                        }).pipe(Stream.runCollect),
                    };
                });
                const before = yield* stored;
                const console = yield* Console.Console;
                const reports: string[] = [];
                for (const valences of [
                    negative,
                    {
                        timeout: PT.Valence.NEUTRAL,
                        unavailable: PT.Valence.POSITIVE,
                    },
                ]) {
                    const output: string[] = [];
                    const config = {
                        snapshotPath: options.snapshotPath,
                        testSuite: {
                            name: 'saved-label-settings',
                            schemas,
                            program,
                            testCases: [],
                            evaluations: {answer: answer({}, valences)},
                        },
                    };
                    yield* effectNoDeps(config, [
                        'node',
                        'suite',
                        'diff',
                        '--from',
                        `run:${from.id}`,
                        '--to',
                        `run:${to.id}`,
                    ]).pipe(
                        Effect.provideService(
                            Console.Console,
                            new Proxy(console, {
                                get: (target, key, receiver) =>
                                    key === 'log'
                                        ? (...args: readonly unknown[]) => {
                                              output.push(
                                                  args.map(String).join(' '),
                                              );
                                          }
                                        : Reflect.get(target, key, receiver),
                            }),
                        ),
                        Effect.provide(
                            Stdio.layerTest({
                                stdout: () =>
                                    Sink.forEach(chunk =>
                                        Effect.sync(() => {
                                            output.push(String(chunk));
                                        }),
                                    ),
                            }),
                        ),
                    );
                    reports.push(output.join('\n'));
                }
                expect({
                    negative: [
                        reports[0].includes(colors.red('failure-timeout')),
                        reports[0].includes(colors.red('failure-unavailable')),
                        reports[0].includes(colors.green('-1')),
                        reports[0].includes(colors.red('1')),
                    ],
                    changed: [
                        reports[1].includes(colors.red('failure-timeout')),
                        reports[1].includes(
                            colors.green('failure-unavailable'),
                        ),
                        reports[1].includes(colors.green('-1')),
                        reports[1].includes(colors.green('1')),
                    ],
                }).toEqual({
                    negative: [true, true, true, true],
                    changed: [false, true, false, true],
                });
                expect(reports.map(text => colors.unstyle(text))).toEqual([
                    colors.unstyle(reports[0]),
                    colors.unstyle(reports[0]),
                ]);
                const table = colors
                    .unstyle(reports[0])
                    .split('STATS')[1]
                    .split('\n')
                    .filter(line => line.startsWith('│'))
                    .map(line =>
                        line
                            .split('│')
                            .slice(1, -1)
                            .map(cell => cell.trim()),
                    );
                expect(table).toEqual([
                    ['evaluation', 'aggregate', 'from', 'to', 'Δ'],
                    ['answer', 'count:failure-timeout', '1', '0', '-1'],
                    ['answer', 'count:failure-unavailable', '0', '1', '1'],
                ]);
                expect({calls, stored: yield* stored}).toEqual({
                    calls: 6,
                    stored: before,
                });
            }).pipe(
                Effect.provide(PT.TestRepository.TestRepository.layer(options)),
            );
            expect(yield* fs.readFile(options.snapshotPath)).toEqual(bytes);
        }).pipe(
            Effect.scoped,
            Effect.provide([NodeServices.layer, NodeCrypto.layerSecureRandom]),
        ),
);
