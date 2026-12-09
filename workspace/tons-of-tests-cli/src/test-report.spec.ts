import * as PT from '@creative-introvert/tons-of-tests';
import {NodeServices} from '@effect/platform-node';
import {expect, it} from '@effect/vitest';
import colors from 'ansi-colors';
import {
    Console,
    Effect,
    FileSystem,
    Layer,
    Option,
    PlatformError,
    Schema,
    SchemaTransformation,
    Sink,
    Stdio,
    Stream,
} from 'effect';

import {prepareReport} from './test-run.js';
import {effectNoDeps} from './index.js';
import type {ResultFilters} from './common.js';

const numberSchemas = {
    testCase: {input: Schema.Finite, expected: Schema.Finite},
};
/** An evaluation of the whole value that counts `TP` and `FP` results. */
const evaluation = <A>(
    schema: Schema.Codec<A, unknown>,
    label: (output: A, expected: A) => string = (output, expected) =>
        Schema.toEquivalence(schema)(output, expected) ? 'TP' : 'FP',
) => ({
    schemas: {actual: schema, expected: schema},
    evaluate: (output: A, expected: A) =>
        Effect.succeed({
            actual: output,
            expected,
            label: label(output, expected),
        }),
    aggregates: [
        PT.Label.count({label: 'TP'}),
        PT.Label.count({label: 'FP'}),
    ] as const,
});
const evaluations = {result: evaluation(Schema.Finite)};
const ReportInput = Schema.Struct({id: Schema.Int, note: Schema.String});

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

/** Text of a table's rows, split into trimmed cells, without colors. */
const tableRows = (text: string) =>
    colors
        .unstyle(text)
        .split('\n')
        .filter(line => line.startsWith('│'))
        .map(line =>
            line
                .split('│')
                .slice(1, -1)
                .map(cell => cell.trim()),
        );

const services = Layer.merge(
    PT.TestRepository.TestRepository.TestLayer,
    NodeServices.layer,
);

it.effect(
    'fresh and cached reports compare and display bigint and Date values',
    () =>
        Effect.gen(function* () {
            const Value = Schema.Struct({
                amount: Schema.BigIntFromString,
                at: Schema.Date,
                measurements: Schema.Record(Schema.String, Schema.BigInt),
            });
            const input = {
                amount: 9_007_199_254_740_993n,
                at: new Date('2026-01-01T00:00:00Z'),
                measurements: {z: 2n, a: 1n},
            };
            let offset = 0n;
            let calls = 0;
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'rich-report',
                    schemas: {testCase: {input: Value, expected: Value}},
                    evaluations: {value: evaluation(Value)},
                    testCases: [{input, expected: input}],
                    program: (value: typeof Value.Type) =>
                        Effect.sync(() => {
                            calls++;
                            return {
                                ...value,
                                amount: value.amount + offset,
                                at: new Date(value.at.getTime()),
                            };
                        }),
                },
            };
            const first = yield* prepareReport({
                mode: 'summarize',
                config,
                cached: false,
            });
            const repository = yield* PT.TestRepository.TestRepository;
            yield* repository.commitTestRuns([first.run]);
            const unchanged = yield* prepareReport({
                mode: 'diff',
                config,
                cached: false,
            });
            offset = 1n;
            const fresh = yield* prepareReport({
                mode: 'diff',
                config,
                cached: false,
            });
            const cached = yield* prepareReport({
                mode: 'diff',
                config,
                cached: true,
            });
            const counts = (TP: number, FP: number) => [
                {
                    evaluation: 'value',
                    cases: 1,
                    aggregates: {'count:TP': TP, 'count:FP': FP},
                },
            ];
            const output = (yield* fresh.chunks.pipe(Stream.runCollect)).join(
                '',
            );
            expect({
                calls,
                passing: view(first.toStats),
                unchanged: unchanged.count,
                changed: [fresh.count, view(fresh.toStats)],
                cachedAfter: view(cached.toStats),
                cachedOutput: (yield* cached.chunks.pipe(
                    Stream.runCollect,
                )).join(''),
            }).toEqual({
                calls: 3,
                passing: counts(1, 0),
                unchanged: 0,
                changed: [1, counts(0, 1)],
                cachedAfter: counts(0, 1),
                cachedOutput: output,
            });
            const [result] = yield* repository
                .getTestResultsStream(cached.run, config.testSuite)
                .pipe(Stream.runCollect);
            expect({
                input: result.input,
                actual: result.actual,
                expected: result.expected,
            }).toEqual({
                input,
                actual: {...input, amount: input.amount + 1n},
                expected: input,
            });
            expect(output).toContain('"9007199254740994"');
            expect(output).toContain('2026-01-01T00:00:00.000Z');
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect.each([
    {mode: 'summarize' as const, filtered: false},
    {mode: 'summarize' as const, filtered: true},
    {mode: 'diff' as const, filtered: false},
    {mode: 'diff' as const, filtered: true},
])(
    '$mode renders the selected rows and computes exact aggregates across batches (filtered=$filtered)',
    ({mode, filtered}) =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            const names = ['budget', 'need', 'timeline'] as const;
            const config = {
                snapshotPath: ':memory:',
                displayConfig: {columnPadding: 3},
                testSuite: {
                    name: 'report',
                    schemas: {
                        testCase: {input: ReportInput, expected: Schema.Finite},
                    },
                    evaluations: {
                        budget: evaluation(Schema.Finite),
                        need: evaluation(Schema.Finite),
                        timeline: evaluation(Schema.Finite),
                    },
                    testCases: [],
                    program: (input: typeof ReportInput.Type) =>
                        Effect.succeed(input.id),
                },
            };
            const makeResults = (
                changed: boolean,
            ): PT.Test.TestResult<typeof ReportInput.Type, number, number>[] =>
                Array.from({length: 103}, (_, caseIndex) =>
                    names.map(
                        (
                            evaluation,
                        ): PT.Test.TestResult<
                            typeof ReportInput.Type,
                            number,
                            number
                        > => {
                            const isChanged =
                                changed &&
                                caseIndex % 3 === 0 &&
                                evaluation !== 'timeline';
                            return {
                                id: `${caseIndex}:${evaluation}:${isChanged}`,
                                caseHash: `case-${caseIndex}`,
                                evaluation,
                                caseIndex,
                                input: {
                                    id: caseIndex,
                                    note: 'first line\nsecond line 日本語',
                                },
                                actual: isChanged ? caseIndex + 1 : caseIndex,
                                expected: caseIndex,
                                label: isChanged ? 'FP' : 'TP',
                                tags:
                                    caseIndex % 2 === 0
                                        ? ['included', 'a,b']
                                        : [],
                            };
                        },
                    ),
                ).flat();
            const {run: previousAttempt} = yield* repository.withTestRun(
                {suite: 'report', variant: 'default'},
                run =>
                    repository.insertTestResults(
                        makeResults(false),
                        run,
                        config.testSuite,
                    ),
            );
            const [previous] = yield* repository.commitTestRuns([
                previousAttempt,
            ]);
            yield* repository.withTestRun(
                {suite: 'report', variant: 'default'},
                run =>
                    repository.insertTestResults(
                        makeResults(true),
                        run,
                        config.testSuite,
                    ),
            );
            const filters: ResultFilters = filtered
                ? {
                      evaluations: Option.some(['budget', 'timeline']),
                      orTags: Option.some(['included']),
                  }
                : {};
            const aggregated = (row: PT.Test.TestResult) =>
                !filtered ||
                (row.caseIndex % 2 === 0 && row.evaluation !== 'need');
            const summaries = (rows: ReadonlyArray<PT.Test.TestResult>) =>
                names
                    .filter(name => !filtered || name !== 'need')
                    .map(name => {
                        const selected = rows.filter(
                            row => row.evaluation === name && aggregated(row),
                        );
                        return {
                            evaluation: name,
                            cases: selected.length,
                            aggregates: {
                                'count:TP': selected.filter(
                                    row => row.label === 'TP',
                                ).length,
                                'count:FP': selected.filter(
                                    row => row.label === 'FP',
                                ).length,
                            },
                        };
                    });
            const visible = makeResults(true).filter(
                row =>
                    aggregated(row) &&
                    (mode === 'summarize' || row.label === 'FP'),
            );
            const report = yield* prepareReport({
                mode,
                config,
                cached: true,
                ...filters,
            });
            const output = yield* report.chunks.pipe(
                Stream.runFold(
                    () => '',
                    (text, chunk) => text + chunk,
                ),
            );
            expect({
                count: report.count,
                after: view(report.toStats),
                before: Option.map(report.fromStats, view),
            }).toEqual({
                count: visible.length,
                after: summaries(makeResults(true)),
                before:
                    mode === 'diff'
                        ? Option.some(summaries(makeResults(false)))
                        : Option.none(),
            });
            expect(output).toContain('first line');
            expect(output).toContain('日本語');
            if (mode === 'diff') {
                expect(output).toContain(`run:${previous.id}`);
                expect(output).toContain('to: report / default / cache');
            }
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect('fresh and cached reports use both directions of custom codecs', () =>
    Effect.gen(function* () {
        const Value = Schema.Finite.pipe(
            Schema.decodeTo(
                Schema.Finite,
                SchemaTransformation.transform({
                    decode: value => value + 1,
                    encode: value => value - 1,
                }),
            ),
        );
        const config = {
            snapshotPath: ':memory:',
            testSuite: {
                name: 'fresh-schema',
                testCases: [{input: 42, expected: 42}],
                program: (input: number) => Effect.succeed(input),
                schemas: {
                    testCase: {input: Schema.Finite, expected: Value},
                },
                evaluations: {value: evaluation(Value)},
            },
        };
        const report = yield* prepareReport({
            mode: 'summarize',
            config,
            cached: false,
        });
        const output = yield* report.chunks.pipe(
            Stream.runFold(
                () => '',
                (text, chunk) => text + chunk,
            ),
        );
        const cached = yield* prepareReport({
            mode: 'summarize',
            config,
            cached: true,
        });
        const [, header, row] = tableRows(output);
        expect({
            count: report.count,
            passing: view(report.toStats)[0].aggregates['count:TP'],
            // Rows show encoded values: the input as is, the expected value minus 1.
            cells: Object.fromEntries(
                header.map((label, index) => [label, row[index]]),
            ),
            cached: (yield* cached.chunks.pipe(Stream.runCollect)).join(''),
        }).toMatchObject({
            count: 1,
            passing: 1,
            cells: {input: '42', expected: '41'},
            cached: output,
        });
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'duplicate cases have the same fresh and cached counts and call the program once per case',
    () =>
        Effect.gen(function* () {
            let calls = 0;
            const cases = Array.from({length: 120}, (_, input) => ({
                input,
                expected: input,
            }));
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'duplicate-report',
                    schemas: numberSchemas,
                    evaluations,
                    testCases: Stream.fromIterable([...cases, ...cases]),
                    program: (input: number) =>
                        Effect.sync(() => {
                            calls++;
                            return input;
                        }),
                },
            };
            const first = yield* prepareReport({
                mode: 'summarize',
                config,
                cached: false,
            });
            const cached = yield* prepareReport({
                mode: 'summarize',
                config,
                cached: true,
            });
            expect({
                calls,
                counts: [first.count, cached.count],
                cases: [first.toStats[0].cases, cached.toStats[0].cases],
            }).toEqual({calls: 120, counts: [120, 120], cases: [120, 120]});
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect('failed reports remove their temporary file', () =>
    Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const files: string[] = [];
        const failure = PlatformError.systemError({
            _tag: 'Unknown',
            module: 'FileSystem',
            method: 'makeTempFileScoped',
        });
        const config = {
            snapshotPath: ':memory:',
            testSuite: {
                name: 'report-cleanup',
                schemas: numberSchemas,
                evaluations,
                testCases: Array.from({length: 60}, (_, input) => ({
                    input,
                    expected: input,
                })),
                program: (input: number) => Effect.succeed(input),
            },
        };
        const error = yield* effectNoDeps(config, [
            'node',
            'suite',
            'summarize',
        ]).pipe(
            Effect.provideService(FileSystem.FileSystem, {
                ...fs,
                makeTempFileScoped: options =>
                    fs.makeTempFileScoped(options).pipe(
                        Effect.tap(path =>
                            Effect.sync(() => {
                                files.push(path);
                            }),
                        ),
                        Effect.andThen(Effect.fail(failure)),
                    ),
            }),
            Effect.provide(Stdio.layerTest({})),
            Effect.scoped,
            Effect.flip,
        );
        const saved = Option.getOrThrow(
            yield* (yield* PT.TestRepository.TestRepository).getLatestTestRun({
                suite: 'report-cleanup',
                variant: 'default',
            }),
        );
        expect({
            error,
            createdFiles: files.length,
            filesStillPresent: yield* Effect.forEach(files, path =>
                fs.exists(path),
            ),
            state: saved.state,
        }).toEqual({
            error: failure,
            createdFiles: 1,
            filesStillPresent: [false],
            state: 'Complete',
        });
    }).pipe(Effect.provide(services)),
);

it.effect.each([
    {
        labels: 'TP,failure-timeout',
        visible: ['TP', 'failure-timeout'],
        absent: ['inconclusive'],
    },
    {
        labels: 'failure-timeout',
        visible: ['failure-timeout'],
        absent: ['TP', 'inconclusive'],
    },
    {
        labels: 'not-recorded',
        visible: [],
        absent: ['TP', 'failure-timeout', 'inconclusive'],
    },
])(
    'CLI filters rows by $labels while aggregates and the cache keep every result',
    scenario =>
        Effect.gen(function* () {
            let calls = 0;
            const config = {
                snapshotPath: ':memory:',
                displayConfig: {colorize: false},
                testSuite: {
                    name: 'custom-filter',
                    schemas: numberSchemas,
                    testCases: [1, 2, 3].map(input => ({
                        input,
                        expected: input,
                    })),
                    program: (input: number) =>
                        Effect.sync(() => {
                            calls++;
                            return input;
                        }),
                    evaluations: {
                        answer: {
                            ...evaluation(Schema.Finite, output =>
                                output === 1
                                    ? 'TP'
                                    : output === 2
                                      ? 'failure-timeout'
                                      : 'inconclusive',
                            ),
                            aggregates: [
                                PT.Label.count({label: 'TP'}),
                                PT.Label.count({label: 'failure-timeout'}),
                            ] as const,
                        },
                    },
                },
            };
            const output: string[] = [];
            const console = yield* Console.Console;
            yield* effectNoDeps(config, [
                'node',
                'suite',
                'summarize',
                '--labels',
                scenario.labels,
            ]).pipe(
                Effect.provideService(
                    Console.Console,
                    new Proxy(console, {
                        get: (target, key, receiver) =>
                            key === 'log'
                                ? (...args: readonly unknown[]) => {
                                      output.push(args.map(String).join(' '));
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
            const text = output.join('\n');
            const [rows, stats] = text.split('STATS');
            // Result rows start with their number, for example `1/2`.
            const labels = tableRows(rows)
                .filter(row => /^\d+\/\d+$/.test(row[0]))
                .map(row => row[6]);
            const [header, values] = tableRows(stats);
            const repository = yield* PT.TestRepository.TestRepository;
            const saved = Option.getOrThrow(
                yield* repository.getLatestTestRun({
                    suite: config.testSuite.name,
                    variant: 'default',
                }),
            );
            expect({
                colored: text !== colors.unstyle(text),
                labels,
                absent: scenario.absent.filter(label => labels.includes(label)),
                stats: Object.fromEntries(
                    header.map((label, index) => [label, values[index]]),
                ),
                calls,
                saved: (yield* repository
                    .getTestResultsStream(saved, config.testSuite)
                    .pipe(Stream.runCollect)).map(row => row.label),
            }).toEqual({
                colored: false,
                labels: scenario.visible,
                absent: [],
                stats: {
                    evaluation: 'answer',
                    cases: '3',
                    'count:TP': '1',
                    'count:failure-timeout': '1',
                },
                calls: 3,
                saved: ['TP', 'failure-timeout', 'inconclusive'],
            });
        }).pipe(Effect.provide(services)),
);

it.effect.each(['', ' TP', 'TP,', 'failure\ntimeout'])(
    'CLI rejects malformed label filter %j before running tests',
    labels =>
        Effect.gen(function* () {
            let calls = 0;
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'invalid-label-filter',
                    schemas: numberSchemas,
                    evaluations,
                    testCases: [{input: 1, expected: 1}],
                    program: (input: number) =>
                        Effect.sync(() => {
                            calls++;
                            return input;
                        }),
                },
            };
            const error = yield* effectNoDeps(config, [
                'node',
                'suite',
                'summarize',
                '--labels',
                labels,
            ]).pipe(Effect.provide(Stdio.layerTest({})), Effect.flip);
            expect({tag: error._tag, calls}).toEqual({
                tag: 'ShowHelp',
                calls: 0,
            });
        }).pipe(Effect.provide(services)),
);

it.effect(
    'fresh and cached summaries color current and previous labels by the current valences',
    () =>
        Effect.gen(function* () {
            let calls = 0;
            let label = 'failure-timeout';
            const answer = (
                aggregates: PT.Test.Evaluation<
                    number,
                    number,
                    number,
                    number
                >['aggregates'],
            ) => ({
                ...evaluation(Schema.Finite, () => label),
                aggregates,
            });
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'custom-style',
                    schemas: numberSchemas,
                    testCases: [{input: 1, expected: 1}],
                    program: (input: number) =>
                        Effect.sync(() => {
                            calls++;
                            return input;
                        }),
                    evaluations: {
                        answer: answer([
                            PT.Label.count({
                                label: 'failure-timeout',
                                valence: PT.Valence.NEGATIVE,
                            }),
                            PT.Label.count({
                                label: 'recovered',
                                valence: PT.Valence.POSITIVE,
                            }),
                        ]),
                    },
                },
            };
            const first = yield* prepareReport({
                mode: 'summarize',
                config,
                cached: false,
            });
            // Without a baseline, every result is new.
            expect(
                (yield* first.chunks.pipe(Stream.runCollect)).join(''),
            ).toContain(colors.yellow('failure-timeout'));
            const repository = yield* PT.TestRepository.TestRepository;
            yield* repository.commitTestRuns([first.run]);
            label = 'recovered';
            const fresh = yield* prepareReport({
                mode: 'summarize',
                config,
                cached: false,
            });
            const cached = yield* prepareReport({
                mode: 'summarize',
                config,
                cached: true,
            });
            const output = (yield* fresh.chunks.pipe(Stream.runCollect)).join(
                '',
            );
            expect(output).toContain(colors.green('recovered'));
            expect(output).toContain(colors.red('failure-timeout'));
            expect({
                calls,
                after: view(fresh.toStats),
                cached: (yield* cached.chunks.pipe(Stream.runCollect)).join(''),
            }).toEqual({
                calls: 2,
                after: [
                    {
                        evaluation: 'answer',
                        cases: 1,
                        aggregates: {
                            'count:failure-timeout': 0,
                            'count:recovered': 1,
                        },
                    },
                ],
                cached: output,
            });
            const neutral = yield* prepareReport({
                mode: 'summarize',
                config: {
                    ...config,
                    testSuite: {
                        ...config.testSuite,
                        evaluations: {
                            answer: answer([PT.Classify.precision()]),
                        },
                    },
                },
                cached: true,
            });
            const neutralOutput = (yield* neutral.chunks.pipe(
                Stream.runCollect,
            )).join('');
            expect(neutralOutput).toContain(' failure-timeout ');
            expect(neutralOutput).toContain(' recovered ');
            const plain = yield* prepareReport({
                mode: 'summarize',
                config: {...config, displayConfig: {colorize: false}},
                cached: true,
            });
            expect((yield* plain.chunks.pipe(Stream.runCollect)).join('')).toBe(
                colors.unstyle(output),
            );
        }).pipe(Effect.scoped, Effect.provide(services)),
);
