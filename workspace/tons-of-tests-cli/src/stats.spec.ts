import * as PT from '@creative-introvert/tons-of-tests';
import {NodeServices} from '@effect/platform-node';
import {expect, it} from '@effect/vitest';
import colors from 'ansi-colors';
import {
    Effect,
    FileSystem,
    Layer,
    Option,
    Result,
    Schema,
    Sink,
    Stdio,
} from 'effect';

import {effectNoDeps} from './index.js';
import {collectRunStats} from './stats.js';

const schemas = {
    testCase: {input: Schema.Finite, expected: Schema.Finite},
};
/** Compares the whole number, as the suites did before evaluations. */
const evaluations = {
    result: {
        schemas: {actual: Schema.Finite, expected: Schema.Finite},
        evaluate: (output: number, expected: number) =>
            Effect.succeed({
                actual: output,
                expected,
                label: output === expected ? 'TP' : 'FP',
            }),
        aggregates: [PT.Classify.precision()] as const,
    },
};
/** Cases of the first evaluation, or `None` without a run. */
const cases = (row: PT.Show.RunStats) =>
    Option.map(row.stats, ({evaluations}) => evaluations[0].cases);
const services = Layer.mergeAll(
    PT.TestRepository.TestRepository.TestLayer,
    NodeServices.layer,
    Stdio.layerTest({}),
);

it.effect(
    'stats counts unchanged results without preparing a detailed table',
    () =>
        Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            let calls = 0;
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'unchanged',
                    schemas,
                    evaluations,
                    testCases: [
                        {input: 1, expected: 1, tags: ['keep']},
                        {input: 2, expected: 2},
                    ],
                    program: (input: number) =>
                        Effect.sync(() => {
                            calls++;
                            return input;
                        }),
                },
            };
            yield* effectNoDeps(config, ['node', 'suite', 'summarize']);
            yield* effectNoDeps(config, ['node', 'suite', 'commit']);
            yield* effectNoDeps(config, ['node', 'suite', 'stats']).pipe(
                Effect.provideService(FileSystem.FileSystem, {
                    ...fs,
                    makeTempFileScoped: () =>
                        Effect.die('stats must not prepare a result table'),
                }),
            );
            const [all] = yield* collectRunStats({config, cached: true});
            const [filtered] = yield* collectRunStats({
                config,
                cached: true,
                orTags: Option.some(['keep']),
            });
            expect({
                calls,
                all: cases(all),
                filtered: cases(filtered),
            }).toEqual({
                calls: 4,
                all: Option.some(2),
                filtered: Option.some(1),
            });
        }).pipe(Effect.provide(services)),
);

it.effect('stats filters results before grouping them by tag', () =>
    Effect.gen(function* () {
        const config = {
            snapshotPath: ':memory:',
            testSuite: {
                name: 'grouped',
                schemas,
                evaluations,
                testCases: [
                    {input: 1, expected: 1, tags: ['enterprise', 'de']},
                    {input: 2, expected: 2, tags: ['smb', 'de']},
                    {input: 3, expected: 3, tags: ['enterprise']},
                ],
                program: (input: number) => Effect.succeed(input),
            },
        };
        const [row] = yield* collectRunStats({
            config,
            orTags: Option.some(['enterprise']),
            groupBy: 'tag',
        });
        expect(
            Option.map(row.stats, ({evaluations}) =>
                evaluations.map(({group, cases}) => ({group, cases})),
            ),
        ).toEqual(
            Option.some([
                {group: {_tag: 'All'}, cases: 2},
                {group: {_tag: 'Tag', tag: 'enterprise'}, cases: 2},
                {group: {_tag: 'Tag', tag: 'de'}, cases: 1},
            ]),
        );
    }).pipe(Effect.provide(services)),
);

it.effect(
    'executes only configured variants in order and keeps snapshots of removed variants available',
    () =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            let calls = 0;
            const program = (input: number) =>
                Effect.sync(() => {
                    calls++;
                    return input;
                });
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'overview',
                    schemas,
                    evaluations,
                    testCases: [{input: 1, expected: 1}],
                    variants: {A: {program}, B: {program}, C: {program}},
                },
            };
            for (const variant of ['A', 'C', 'A', 'B', 'C', 'A', 'B']) {
                yield* effectNoDeps(config, [
                    'node',
                    'suite',
                    'summarize',
                    '--variant',
                    variant,
                ]);
                yield* effectNoDeps(config, [
                    'node',
                    'suite',
                    'commit',
                    '--variant',
                    variant,
                ]);
            }
            const empty = yield* repository.withTestRun(
                {suite: 'overview', variant: 'empty'},
                () => Effect.void,
            );
            const [savedEmpty] = yield* repository.commitTestRuns([empty.run]);
            const withoutC = {
                ...config,
                testSuite: {
                    ...config.testSuite,
                    variants: {
                        B: {program},
                        A: {program},
                        missing: {program},
                        empty: {program},
                    },
                },
            };
            const before = yield* repository.listTestRuns({
                suite: 'overview',
                limit: 100,
            });
            const rows = yield* collectRunStats({config: withoutC});
            const output: string[] = [];
            yield* effectNoDeps(withoutC, [
                'node',
                'suite',
                'stats',
                '--cached',
            ]).pipe(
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
            expect(
                rows.map(row => ({
                    variant: row.variant,
                    removed: row.removed,
                    source: row.source,
                    store: Option.map(row.stats, ({run}) => run.store),
                    count: cases(row),
                })),
            ).toEqual([
                {
                    variant: 'B',
                    removed: false,
                    source: 'fresh',
                    store: Option.some('cache'),
                    count: Option.some(1),
                },
                {
                    variant: 'A',
                    removed: false,
                    source: 'fresh',
                    store: Option.some('cache'),
                    count: Option.some(1),
                },
                {
                    variant: 'missing',
                    removed: false,
                    source: 'fresh',
                    store: Option.some('cache'),
                    count: Option.some(1),
                },
                {
                    variant: 'empty',
                    removed: false,
                    source: 'fresh',
                    store: Option.some('cache'),
                    count: Option.some(1),
                },
            ]);
            expect(output.join('')).not.toContain('removed');
            expect(output.join('')).toContain('missing');
            expect(output.join('')).not.toContain('run:');
            const saved = yield* collectRunStats({
                config: withoutC,
                references: [
                    {_tag: 'Baseline', variant: 'C'},
                    {_tag: 'Run', id: savedEmpty.id},
                ],
            });
            expect(
                saved.map(row => ({
                    variant: row.variant,
                    removed: row.removed,
                    source: row.source,
                    count: cases(row),
                })),
            ).toEqual([
                {
                    variant: 'C',
                    removed: true,
                    source: 'snapshot',
                    count: Option.some(1),
                },
                {
                    variant: 'empty',
                    removed: false,
                    source: 'snapshot',
                    count: Option.some(0),
                },
            ]);
            expect({
                calls,
                saved: yield* repository.listTestRuns({
                    suite: 'overview',
                    limit: 100,
                }),
            }).toEqual({calls: 11, saved: before});
        }).pipe(Effect.provide(services)),
);

it.effect(
    'explicit runs preserve order, use independent filters, and reject other suites',
    () =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            let calls = 0;
            const program = (input: number) =>
                Effect.sync(() => {
                    calls++;
                    return input;
                });
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'selected',
                    schemas,
                    evaluations,
                    testCases: [
                        {input: 1, expected: 1, tags: ['keep']},
                        {input: 2, expected: 2},
                    ],
                    program,
                },
            };
            const baseline = Effect.map(
                repository.getBaselineTestRun({
                    suite: 'selected',
                    variant: 'default',
                }),
                Option.getOrThrow,
            );
            yield* effectNoDeps(config, ['node', 'suite', 'summarize']);
            yield* effectNoDeps(config, ['node', 'suite', 'commit']);
            const first = yield* baseline;
            const grown = {
                ...config,
                testSuite: {
                    ...config.testSuite,
                    testCases: [
                        ...config.testSuite.testCases,
                        {input: 3, expected: 3, tags: ['keep']},
                    ],
                },
            };
            yield* effectNoDeps(grown, ['node', 'suite', 'summarize']);
            yield* effectNoDeps(grown, ['node', 'suite', 'commit']);
            const second = yield* baseline;
            const otherConfig = {
                ...config,
                testSuite: {...config.testSuite, name: 'other'},
            };
            yield* effectNoDeps(otherConfig, ['node', 'suite', 'summarize']);
            yield* effectNoDeps(otherConfig, ['node', 'suite', 'commit']);
            const other = Option.getOrThrow(
                yield* repository.getBaselineTestRun({
                    suite: 'other',
                    variant: 'default',
                }),
            );
            const snapshots = yield* Effect.all([
                repository.listTestRuns({suite: 'selected', limit: 100}),
                repository.listTestRuns({suite: 'other', limit: 100}),
            ]);
            const rows = yield* collectRunStats({
                config,
                references: [
                    {_tag: 'Run', id: first.id},
                    {_tag: 'Baseline', variant: 'default'},
                    {_tag: 'Run', id: first.id},
                ],
                orTags: Option.some(['keep']),
            });
            expect(
                rows.map(row => [
                    Option.map(row.stats, ({run}) => run.id),
                    cases(row),
                ]),
            ).toEqual([
                [Option.some(first.id), Option.some(1)],
                [Option.some(second.id), Option.some(2)],
                [Option.some(first.id), Option.some(1)],
            ]);
            yield* effectNoDeps(config, [
                'node',
                'suite',
                'stats',
                '--runs',
                `run:${first.id},default,run:${first.id}`,
                '--tags',
                'keep',
            ]);
            const error = yield* effectNoDeps(config, [
                'node',
                'suite',
                'stats',
                '--runs',
                `run:${other.id}`,
            ]).pipe(Effect.flip);
            expect({
                error: error._tag,
                calls,
                snapshots: yield* Effect.all([
                    repository.listTestRuns({suite: 'selected', limit: 100}),
                    repository.listTestRuns({suite: 'other', limit: 100}),
                ]),
            }).toEqual({error: 'InvalidCommandOptions', calls: 7, snapshots});
        }).pipe(Effect.provide(services)),
);

it.effect.each([
    ['--runs', 'default', '--variant', 'default'],
    ['--runs', 'default', '--cached'],
])('rejects incompatible saved stats options %j', args =>
    Effect.gen(function* () {
        const config = {
            snapshotPath: ':memory:',
            testSuite: {
                name: 'invalid-options',
                schemas,
                evaluations,
                testCases: [{input: 1, expected: 1}],
                program: (_input: number) => Effect.die('must not execute'),
            },
        };
        const error = yield* effectNoDeps(config, [
            'node',
            'suite',
            'stats',
            ...args,
        ]).pipe(Effect.flip);
        expect(error._tag).toBe('InvalidCommandOptions');
    }).pipe(Effect.provide(services)),
);

it.effect.each([
    {reference: 'missing', expected: 'TestBaselineNotFound'},
    {reference: 'run:999', expected: 'TestRunNotFound'},
    {reference: '', expected: 'ShowHelp'},
    {reference: 'A,,B', expected: 'ShowHelp'},
    {reference: 'run:-1', expected: 'ShowHelp'},
    {reference: 'run:1.2', expected: 'ShowHelp'},
])(
    'stats refuses $reference without executing a program',
    ({reference, expected}) =>
        Effect.gen(function* () {
            let calls = 0;
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'invalid',
                    schemas,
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
                'stats',
                '--runs',
                reference,
            ]).pipe(Effect.flip);
            expect({tag: error._tag, calls}).toEqual({tag: expected, calls: 0});
        }).pipe(Effect.provide(services)),
);

it.effect(
    'CLI overviews show aggregate columns across fresh, cached, and committed runs',
    () =>
        Effect.gen(function* () {
            let calls = 0;
            const config = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'custom-overview',
                    schemas,
                    testCases: [{input: 1, expected: 1}],
                    variants: {
                        A: {
                            program: (_input: number) =>
                                Effect.sync(() => {
                                    calls++;
                                    return 1;
                                }),
                        },
                        B: {
                            program: (_input: number) =>
                                Effect.sync(() => {
                                    calls++;
                                    return 2;
                                }),
                        },
                    },
                    evaluations: {
                        answer: {
                            schemas: {
                                actual: Schema.Finite,
                                expected: Schema.Finite,
                            },
                            evaluate: (output: number, expected: number) =>
                                Effect.succeed({
                                    actual: output,
                                    expected,
                                    label:
                                        output === 1
                                            ? 'failure-timeout'
                                            : 'constructor',
                                }),
                            aggregates: [
                                PT.Label.count({
                                    label: 'failure-timeout',
                                    valence: PT.Valence.NEGATIVE,
                                }),
                                PT.Label.count({label: 'constructor'}),
                            ] as const,
                        },
                    },
                },
            };
            for (const [index, args] of [
                [],
                ['--cached'],
                ['--runs', 'A,B'],
            ].entries()) {
                if (index === 2)
                    yield* effectNoDeps(config, ['node', 'suite', 'commit']);
                const output: string[] = [];
                yield* effectNoDeps(config, [
                    'node',
                    'suite',
                    'stats',
                    ...args,
                ]).pipe(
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
                const rows = colors
                    .unstyle(output.join(''))
                    .split('\n')
                    .filter(line => line.startsWith('│'))
                    .map(line =>
                        line
                            .split('│')
                            .slice(1, -1)
                            .map(cell => cell.trim()),
                    );
                expect(rows[1].slice(5)).toEqual([
                    'evaluation',
                    'cases',
                    'count:failure-timeout',
                    'count:constructor',
                ]);
                expect(rows.slice(2).map(row => row.slice(5))).toEqual([
                    ['answer', '1', '1', '0'],
                    ['answer', '1', '0', '1'],
                ]);
                expect(rows.slice(2).map(row => row[3])).toEqual(
                    Array.from(
                        {length: 2},
                        () => ['fresh', 'cache', 'snapshot'][index],
                    ),
                );
            }
            expect(calls).toBe(2);
        }).pipe(Effect.provide(services)),
);

/** A suite with two evaluations that counts program calls. */
const twoEvaluations = () => {
    const calls = {count: 0};
    const config = {
        snapshotPath: ':memory:',
        testSuite: {
            name: 'two-evaluations',
            schemas,
            evaluations: {
                first: evaluations.result,
                second: evaluations.result,
            },
            testCases: [{input: 1, expected: 1}],
            program: (input: number) =>
                Effect.sync(() => {
                    calls.count++;
                    return input;
                }),
        },
    };
    return {calls, config};
};

it.effect.each([
    {args: ['--evaluations', 'second'], expected: ['second'], calls: 1},
    {
        args: ['--runs', 'default', '--evaluations', 'second'],
        expected: ['second'],
        calls: 0,
    },
    {
        args: ['--evaluations', 'missing'],
        expected: 'InvalidCommandOptions',
        calls: 0,
    },
])(
    'stats $args shows only the selected evaluation or fails before running programs',
    ({args, expected, calls: expectedCalls}) =>
        Effect.gen(function* () {
            const {calls, config} = twoEvaluations();
            yield* effectNoDeps(config, ['node', 'suite', 'summarize']);
            yield* effectNoDeps(config, ['node', 'suite', 'commit']);
            calls.count = 0;
            const output: string[] = [];
            const result = yield* effectNoDeps(config, [
                'node',
                'suite',
                'stats',
                ...args,
            ]).pipe(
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
                Effect.result,
            );
            const rows = colors
                .unstyle(output.join(''))
                .split('\n')
                .filter(line => line.startsWith('│'))
                .map(line =>
                    line
                        .split('│')
                        .slice(1, -1)
                        .map(cell => cell.trim()),
                );
            const column = rows[1]?.indexOf('evaluation') ?? -1;
            expect({
                outcome: Result.match(result, {
                    onSuccess: () => rows.slice(2).map(row => row[column]),
                    onFailure: error => error._tag,
                }),
                calls: calls.count,
            }).toEqual({outcome: expected, calls: expectedCalls});
        }).pipe(Effect.provide(services)),
);

it.effect('stats --cached fails on a removed evaluation in the cache', () =>
    Effect.gen(function* () {
        const {config} = twoEvaluations();
        const {second: _, ...first} = config.testSuite.evaluations;
        const reduced = {
            ...config,
            testSuite: {...config.testSuite, evaluations: first},
        };
        yield* effectNoDeps(config, ['node', 'suite', 'stats']);
        const error = yield* effectNoDeps(reduced, [
            'node',
            'suite',
            'stats',
            '--cached',
        ]).pipe(Effect.flip);
        expect(
            error._tag === 'TestEvaluationNotFound'
                ? [error.store, error.evaluation]
                : error._tag,
        ).toEqual(['cache', 'second']);
    }).pipe(Effect.provide(services)),
);

it.effect('stats has no --labels option', () =>
    Effect.gen(function* () {
        const config = {
            snapshotPath: ':memory:',
            testSuite: {
                name: 'no-labels',
                schemas,
                evaluations,
                testCases: [{input: 1, expected: 1}],
                program: (_input: number) => Effect.die('must not execute'),
            },
        };
        const error = yield* effectNoDeps(config, [
            'node',
            'suite',
            'stats',
            '--labels',
            'TP',
        ]).pipe(Effect.flip);
        expect(error._tag).toBe('ShowHelp');
    }).pipe(Effect.provide(services)),
);
