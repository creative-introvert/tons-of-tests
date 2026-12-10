import {Command} from 'effect/cli';
import {NodeServices} from '@effect/platform-node';
import * as PT from '@creative-introvert/tons-of-tests';
import {expect, it} from '@effect/vitest';
import {
    Effect,
    Layer,
    Option,
    Result,
    Schema,
    Sink,
    Stdio,
    Stream,
} from 'effect';

import {_commit} from './commit.js';
import {diff as diffCommand} from './diff.js';
import {prepareReport} from './test-run.js';
import {effectNoDeps} from './index.js';
import {collectRunStats} from './stats.js';

const services = Layer.mergeAll(
    PT.TestRepository.TestRepository.TestLayer,
    NodeServices.layer,
    Stdio.layerTest({}),
);
const add = (input: number) => Effect.succeed(input + 1);
const addTwo = (input: number) => Effect.succeed(input + 2);
/** An evaluation of the whole number that counts `TP` and `FP` results. */
const evaluation = (
    label: (output: number, expected: number) => string = (output, expected) =>
        output === expected ? 'TP' : 'FP',
    target: (expected: number) => number = expected => expected,
) => ({
    schemas: {actual: Schema.Finite, expected: Schema.Finite},
    evaluate: (output: number, expected: number) =>
        Effect.succeed({
            actual: output,
            expected: target(expected),
            label: label(output, expected),
        }),
    aggregates: [
        PT.Label.count({label: 'TP'}),
        PT.Label.count({label: 'FP'}),
    ] as const,
});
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
const counts = (cases: number, TP: number, FP: number) => ({
    evaluation: 'result',
    cases,
    aggregates: {'count:TP': TP, 'count:FP': FP},
});
const config = {
    snapshotPath: ':memory:',
    testSuite: {
        name: 'diff',
        schemas: {
            testCase: {input: Schema.Finite, expected: Schema.Finite},
        },
        evaluations: {result: evaluation()},
        testCases: [
            {input: 1, expected: 2},
            {input: 2, expected: 3},
        ],
        program: add,
    },
};

it.effect.each([
    {
        description: 'no baseline',
        baseline: false,
        program: add,
        count: 2,
        after: counts(2, 2, 0),
    },
    {
        description: 'unchanged results',
        baseline: true,
        program: add,
        count: 0,
        after: counts(2, 2, 0),
    },
    {
        description: 'all results changed',
        baseline: true,
        program: addTwo,
        count: 2,
        after: counts(2, 0, 2),
    },
    {
        description: 'one result changed',
        baseline: true,
        program: (input: number) =>
            Effect.succeed(input === 1 ? input + 2 : input + 1),
        count: 1,
        after: counts(2, 1, 1),
    },
])(
    'diff selects the correct rows and aggregates all results with $description',
    ({baseline, program, count, after}) =>
        Effect.gen(function* () {
            if (baseline) {
                yield* prepareReport({
                    mode: 'summarize',
                    config,
                    cached: false,
                });
                yield* _commit({config});
            }
            const report = yield* prepareReport({
                mode: 'diff',
                config: {...config, testSuite: {...config.testSuite, program}},
                cached: false,
            });
            expect({
                count: report.count,
                after: view(report.toStats),
                before: Option.map(report.fromStats, view),
            }).toEqual({
                count,
                after: [after],
                before: baseline
                    ? Option.some([counts(2, 2, 0)])
                    : Option.none(),
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect('an empty committed baseline is still a baseline', () =>
    Effect.gen(function* () {
        const repository = yield* PT.TestRepository.TestRepository;
        const {run} = yield* repository.withTestRun(
            {suite: config.testSuite.name, variant: 'default'},
            () => Effect.void,
        );
        yield* repository.commitTestRuns([run]);
        const report = yield* prepareReport({
            config,
            mode: 'diff',
            cached: false,
        });
        expect({
            count: report.count,
            before: Option.map(report.fromStats, view),
        }).toEqual({count: 2, before: Option.some([counts(0, 0, 0)])});
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect.each([
    {
        description: 'unchanged results',
        program: add,
        expected: {success: true, count: 0},
    },
    {
        description: 'changed results',
        program: addTwo,
        expected: {success: false, count: 2},
    },
])('--exit-on-diff handles $description', ({program, expected}) =>
    Effect.gen(function* () {
        yield* prepareReport({mode: 'summarize', config, cached: false});
        yield* _commit({config});
        const result = yield* Command.runWith(
            diffCommand({...config, testSuite: {...config.testSuite, program}}),
            {version: 'test', renderErrors: false},
        )(['--exit-on-diff']).pipe(Effect.result);
        expect(
            Result.match(result, {
                onSuccess: () => ({success: true, count: 0}),
                onFailure: error => ({
                    success: false,
                    count:
                        error._tag === 'DiffNonEmpty'
                            ? error.count
                            : error._tag,
                }),
            }),
        ).toEqual(expected);
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect.each([
    {changed: ['A'], filters: [], count: 1},
    {changed: ['B'], filters: [], count: 1},
    {changed: ['A', 'B'], filters: [], count: 2},
    {changed: ['A', 'B'], filters: ['--labels', 'TN'], count: 0},
])(
    'renders every variant before applying --exit-on-diff ($changed, $count)',
    ({changed, filters, count}) =>
        Effect.gen(function* () {
            const baseline = {
                ...config,
                testSuite: {
                    name: 'multi-diff',
                    schemas: config.testSuite.schemas,
                    evaluations: config.testSuite.evaluations,
                    testCases: [{input: 1, expected: 1}],
                    variants: {
                        A: {program: (input: number) => Effect.succeed(input)},
                        B: {program: (input: number) => Effect.succeed(input)},
                    },
                },
            };
            yield* effectNoDeps(baseline, ['node', 'suite', 'summarize']);
            yield* effectNoDeps(baseline, ['node', 'suite', 'commit']);
            const calls: string[] = [];
            const program = (variant: string) => (input: number) =>
                Effect.sync(() => {
                    calls.push(variant);
                    return changed.includes(variant) ? input + 1 : input;
                });
            const output: string[] = [];
            const result = yield* effectNoDeps(
                {
                    ...baseline,
                    testSuite: {
                        ...baseline.testSuite,
                        variants: {
                            A: {program: program('A')},
                            B: {program: program('B')},
                        },
                    },
                },
                ['node', 'suite', 'diff', '--exit-on-diff', ...filters],
            ).pipe(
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
            expect({
                calls,
                outcome: Result.match(result, {
                    onSuccess: () => 0,
                    onFailure: error =>
                        error._tag === 'DiffNonEmpty'
                            ? error.count
                            : error._tag,
                }),
                rendered: output.join('').match(/to: multi-diff \/ [AB]/g),
            }).toEqual({
                calls: ['A', 'B'],
                outcome: count,
                rendered: ['to: multi-diff / A', 'to: multi-diff / B'],
            });
        }).pipe(Effect.provide(services)),
);

it.effect(
    'a changed evaluation target is visible when result and label stay the same',
    () =>
        Effect.gen(function* () {
            const base = {
                ...config,
                testSuite: {
                    ...config.testSuite,
                    testCases: [{input: 1, expected: 5}],
                    evaluations: {result: evaluation(() => 'FP')},
                },
            };
            yield* prepareReport({
                mode: 'summarize',
                config: base,
                cached: false,
            });
            yield* _commit({config: base});
            const changed = {
                ...base,
                testSuite: {
                    ...base.testSuite,
                    evaluations: {
                        result: evaluation(
                            () => 'FP',
                            expected => expected * 2,
                        ),
                    },
                },
            };
            const report = yield* prepareReport({
                mode: 'diff',
                config: changed,
                cached: false,
            });
            expect({
                count: report.count,
                after: view(report.toStats),
                before: Option.map(report.fromStats, view),
            }).toEqual({
                count: 1,
                after: [counts(1, 0, 1)],
                before: Option.some([counts(1, 0, 1)]),
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'baseline aggregates match stats for the baseline after the next run drops a case',
    () =>
        Effect.gen(function* () {
            // Depends on result order, so it only matches when both read the baseline in saved order.
            const last = PT.Aggregate.make({
                name: 'last',
                initial: () => Option.none<number>(),
                step: (state, {measure}) =>
                    measure === undefined ? state : Option.some(measure),
                finish: state => state,
            });
            const base = {
                ...config,
                testSuite: {
                    ...config.testSuite,
                    evaluations: {
                        result: {
                            ...evaluation(),
                            evaluate: (output: number, expected: number) =>
                                Effect.succeed({
                                    actual: output,
                                    expected,
                                    label: 'TP',
                                    measure: output - 1,
                                }),
                            aggregates: [last] as const,
                        },
                    },
                },
            };
            yield* prepareReport({
                mode: 'summarize',
                config: base,
                cached: false,
            });
            yield* _commit({config: base});
            const report = yield* prepareReport({
                mode: 'diff',
                config: {
                    ...base,
                    testSuite: {
                        ...base.testSuite,
                        testCases: [base.testSuite.testCases[1]],
                    },
                },
                cached: false,
            });
            const [stats] = yield* collectRunStats({
                config: base,
                references: [{_tag: 'Baseline', variant: 'default'}],
            });
            const lastOf = (
                summaries: ReadonlyArray<PT.Test.EvaluationStats>,
            ) => view(summaries)[0].aggregates;
            expect({
                diff: Option.map(report.fromStats, lastOf),
                stats: Option.map(stats.stats, ({evaluations}) =>
                    lastOf(evaluations),
                ),
            }).toEqual({
                diff: Option.some({last: 2}),
                stats: Option.some({last: 2}),
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'matches prior results before filtering labels and fails to read a baseline with a removed evaluation',
    () =>
        Effect.gen(function* () {
            const expected = {budget: 100, need: 2};
            const field = (key: keyof typeof expected) => ({
                ...evaluation(),
                evaluate: (output: typeof expected, target: typeof expected) =>
                    Effect.succeed({
                        actual: output[key],
                        expected: target[key],
                        label: output[key] === target[key] ? 'TP' : 'FP',
                    }),
            });
            const base = {
                snapshotPath: ':memory:',
                testSuite: {
                    name: 'grouped-diff',
                    schemas: {
                        testCase: {
                            input: Schema.String,
                            expected: Schema.Struct({
                                budget: Schema.Finite,
                                need: Schema.Finite,
                            }),
                        },
                    },
                    testCases: [
                        {input: 'call-1', expected, tags: ['enterprise', 'de']},
                    ],
                    program: (_: string) => Effect.succeed(expected),
                    evaluations: {budget: field('budget'), need: field('need')},
                },
            };
            yield* prepareReport({
                mode: 'summarize',
                config: base,
                cached: false,
            });
            yield* _commit({config: base});
            const changed = {
                ...base,
                testSuite: {
                    ...base.testSuite,
                    program: (_: string) =>
                        Effect.succeed({budget: 80, need: 2}),
                },
            };
            const filters = {
                evaluations: Option.some(['budget']),
                labels: Option.some(['FP'] as const),
                orTags: Option.some(['enterprise']),
                andTags: Option.some(['enterprise', 'de']),
            };
            const report = yield* prepareReport({
                mode: 'diff',
                config: changed,
                cached: false,
                ...filters,
            });
            const cachedDiff = yield* prepareReport({
                mode: 'diff',
                config: changed,
                cached: true,
                ...filters,
            });
            const cache = yield* prepareReport({
                mode: 'summarize',
                config: changed,
                cached: true,
            });
            const budget = (TP: number, FP: number) => [
                {...counts(1, TP, FP), evaluation: 'budget'},
            ];
            expect({
                visible: report.count,
                after: view(report.toStats),
                before: Option.map(report.fromStats, view),
                cachedCount: cache.count,
                cachedAfter: view(cachedDiff.toStats),
                cachedOutput: yield* cachedDiff.chunks.pipe(Stream.runCollect),
            }).toEqual({
                visible: 1,
                after: budget(0, 1),
                before: Option.some(budget(1, 0)),
                cachedCount: 2,
                cachedAfter: budget(0, 1),
                cachedOutput: yield* report.chunks.pipe(Stream.runCollect),
            });
            const {need: _, ...budgetOnly} = changed.testSuite.evaluations;
            const error = yield* prepareReport({
                mode: 'diff',
                config: {
                    ...changed,
                    testSuite: {...changed.testSuite, evaluations: budgetOnly},
                },
                cached: false,
            }).pipe(Effect.flip);
            expect(error).toMatchObject({
                _tag: 'TestEvaluationNotFound',
                evaluation: 'need',
                store: 'snapshot',
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect('groups each side of a diff by the tags saved with its run', () =>
    Effect.gen(function* () {
        const withTag = (tag: string) => ({
            ...config,
            testSuite: {
                ...config.testSuite,
                name: 'retagged',
                testCases: [{input: 1, expected: 2, tags: [tag]}],
            },
        });
        yield* prepareReport({
            mode: 'summarize',
            config: withTag('old'),
            cached: false,
        });
        yield* _commit({config: withTag('old')});
        const report = yield* prepareReport({
            mode: 'diff',
            config: withTag('new'),
            cached: false,
            groupBy: 'tag',
        });
        const groups = (stats: ReadonlyArray<PT.Test.EvaluationStats>) =>
            stats.map(({group}) => group);
        expect({
            to: groups(report.toStats),
            from: Option.map(report.fromStats, groups),
        }).toEqual({
            to: [{_tag: 'All'}, {_tag: 'Tag', tag: 'new'}],
            from: Option.some([{_tag: 'All'}, {_tag: 'Tag', tag: 'old'}]),
        });
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'diff --labels shows only matching rows while aggregates include every result',
    () =>
        Effect.gen(function* () {
            const base = {
                ...config,
                testSuite: {
                    ...config.testSuite,
                    testCases: [1, 2, 3].map(input => ({
                        input,
                        expected: input + 1,
                    })),
                },
            };
            yield* prepareReport({
                mode: 'summarize',
                config: base,
                cached: false,
            });
            yield* _commit({config: base});
            const report = yield* prepareReport({
                mode: 'diff',
                config: {
                    ...base,
                    testSuite: {
                        ...base.testSuite,
                        program: (input: number) =>
                            Effect.succeed(input === 1 ? input : input + 1),
                    },
                },
                cached: false,
                labels: Option.some(['FP']),
            });
            const output = (yield* report.chunks.pipe(Stream.runCollect)).join(
                '',
            );
            expect({
                count: report.count,
                changed: output.match(/\bchanged\b/g)?.length,
                after: view(report.toStats),
                before: Option.map(report.fromStats, view),
            }).toEqual({
                count: 1,
                changed: 1,
                after: [counts(3, 2, 1)],
                before: Option.some([counts(3, 3, 0)]),
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'saved references include removals, reject other suites, and do not run programs or change baselines',
    () =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            let calls = 0;
            const base = {
                ...config,
                testSuite: {
                    name: config.testSuite.name,
                    schemas: config.testSuite.schemas,
                    evaluations: config.testSuite.evaluations,
                    testCases: config.testSuite.testCases,
                    variants: {
                        A: {
                            program: (input: number) =>
                                Effect.sync(() => {
                                    calls++;
                                    return input + 1;
                                }),
                        },
                        B: {
                            program: (input: number) =>
                                Effect.sync(() => {
                                    calls++;
                                    return input + 1;
                                }),
                        },
                    },
                },
            };
            const old = yield* prepareReport({
                config: base,
                mode: 'summarize',
                cached: false,
                variant: 'A',
            });
            const [savedOld] = yield* repository.commitTestRuns([old.run]);
            const current = yield* prepareReport({
                config: {
                    ...base,
                    testSuite: {
                        ...base.testSuite,
                        testCases: [base.testSuite.testCases[0]],
                    },
                },
                mode: 'summarize',
                cached: false,
                variant: 'B',
            });
            const [savedCurrent] = yield* repository.commitTestRuns([
                current.run,
            ]);
            yield* prepareReport({
                config: base,
                mode: 'summarize',
                cached: false,
                variant: 'A',
            });
            yield* prepareReport({
                config: base,
                mode: 'summarize',
                cached: false,
                variant: 'B',
            });
            const external = yield* prepareReport({
                config: {
                    ...base,
                    testSuite: {
                        ...base.testSuite,
                        name: 'other-suite',
                        testCases: [base.testSuite.testCases[0]],
                    },
                },
                mode: 'summarize',
                cached: false,
                variant: 'A',
            });
            const [savedExternal] = yield* repository.commitTestRuns([
                external.run,
            ]);
            const before = yield* repository.listTestRuns({
                suite: config.testSuite.name,
                limit: 100,
            });
            const otherBefore = yield* repository.listTestRuns({
                suite: 'other-suite',
                limit: 100,
            });
            for (const references of [
                {from: 'A', to: 'B', selected: savedCurrent},
                {
                    from: `run:${savedOld.id}`,
                    to: `run:${savedCurrent.id}`,
                    selected: savedCurrent,
                },
            ]) {
                const output: string[] = [];
                const error = yield* effectNoDeps(base, [
                    'node',
                    'suite',
                    'diff',
                    '--from',
                    references.from,
                    '--to',
                    references.to,
                    '--exit-on-diff',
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
                    Effect.flip,
                );
                expect(
                    error._tag === 'DiffNonEmpty' ? error.count : error._tag,
                ).toBe(1);
                expect(output.join('')).toContain(
                    `from: ${savedOld.suite} / ${savedOld.variant} / run:${savedOld.id}`,
                );
                expect(output.join('')).toContain(
                    `to: ${references.selected.suite} / ${references.selected.variant} / run:${references.selected.id}`,
                );
                expect(output.join('')).toContain('removed');
            }
            const otherSuite = yield* effectNoDeps(base, [
                'node',
                'suite',
                'diff',
                '--from',
                `run:${savedExternal.id}`,
                '--to',
                'B',
            ]).pipe(Effect.flip);
            expect(otherSuite._tag).toBe('InvalidCommandOptions');
            expect({
                calls,
                runs: yield* repository.listTestRuns({
                    suite: config.testSuite.name,
                    limit: 100,
                }),
                other: yield* repository.listTestRuns({
                    suite: 'other-suite',
                    limit: 100,
                }),
            }).toEqual({calls: 8, runs: before, other: otherBefore});
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect.each([
    {args: ['--from', 'A'], tag: 'InvalidCommandOptions'},
    {args: ['--to', 'B'], tag: 'InvalidCommandOptions'},
    {
        args: ['--from', 'A', '--to', 'B', '--variant', 'A'],
        tag: 'InvalidCommandOptions',
    },
    {
        args: ['--from', 'A', '--to', 'B', '--cached'],
        tag: 'InvalidCommandOptions',
    },
    {args: ['--from', 'run:0', '--to', 'B'], tag: 'ShowHelp'},
    {args: ['--from', 'run:1x', '--to', 'B'], tag: 'ShowHelp'},
    {args: ['--from', 'run:9007199254740992', '--to', 'B'], tag: 'ShowHelp'},
    {args: ['--from', 'A', '--to', 'B'], tag: 'TestBaselineNotFound'},
    {args: ['--from', 'run:999', '--to', 'B'], tag: 'TestRunNotFound'},
    {args: ['--evaluations', 'missing'], tag: 'InvalidCommandOptions'},
])('rejects invalid diff selections before execution ($tag)', ({args, tag}) =>
    Effect.gen(function* () {
        let calls = 0;
        const selected = {
            ...config,
            testSuite: {
                ...config.testSuite,
                program: (input: number) =>
                    Effect.sync(() => {
                        calls++;
                        return input;
                    }),
            },
        };
        const error = yield* Command.runWith(diffCommand(selected), {
            version: 'test',
            renderErrors: false,
        })(args).pipe(Effect.flip);
        const repository = yield* PT.TestRepository.TestRepository;
        expect({
            tag: error._tag,
            calls,
            runs: yield* repository.listTestRuns({
                suite: selected.testSuite.name,
                limit: 100,
            }),
        }).toEqual({tag, calls: 0, runs: []});
    }).pipe(Effect.provide(services)),
);

it.effect.each([
    {before: 'failure-timeout', after: 'failure-timeout', count: 0},
    {before: 'TP', after: 'failure-timeout', count: 1},
    {before: 'failure-timeout', after: 'failure-unavailable', count: 1},
])(
    '--exit-on-diff handles $before to $after regardless of valence',
    ({before, after, count}) =>
        Effect.gen(function* () {
            let label = before;
            const custom = {
                ...config,
                displayConfig: {colorize: false},
                testSuite: {
                    ...config.testSuite,
                    testCases: [{input: 1, expected: 2}],
                    evaluations: {
                        result: {
                            ...evaluation(() => label),
                            aggregates: [
                                PT.Label.count({
                                    label: 'failure-timeout',
                                    valence: PT.Valence.NEGATIVE,
                                }),
                                PT.Label.count({
                                    label: 'failure-unavailable',
                                    valence: PT.Valence.NEGATIVE,
                                }),
                            ] as const,
                        },
                    },
                },
            };
            yield* prepareReport({
                config: custom,
                mode: 'summarize',
                cached: false,
            });
            yield* _commit({config: custom});
            label = after;
            const outcome = yield* effectNoDeps(custom, [
                'node',
                'suite',
                'diff',
                '--exit-on-diff',
                '--labels',
                after,
            ]).pipe(Effect.result);
            expect(
                Result.match(outcome, {
                    onSuccess: () => 0,
                    onFailure: error =>
                        error._tag === 'DiffNonEmpty'
                            ? error.count
                            : error._tag,
                }),
            ).toBe(count);
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'custom label filters use the to-side label and the from-side label for removed results',
    () =>
        Effect.gen(function* () {
            let stage: 'before' | 'after' = 'before';
            const custom = {
                ...config,
                testSuite: {
                    ...config.testSuite,
                    evaluations: {
                        result: evaluation(output =>
                            output === 3
                                ? 'removed-category'
                                : stage === 'before'
                                  ? 'old-category'
                                  : 'new-category',
                        ),
                    },
                },
            };
            yield* prepareReport({
                config: custom,
                mode: 'summarize',
                cached: false,
            });
            yield* _commit({config: custom});
            stage = 'after';
            const changed = {
                ...custom,
                testSuite: {
                    ...custom.testSuite,
                    testCases: [{input: 1, expected: 2}],
                },
            };
            yield* prepareReport({
                config: changed,
                mode: 'diff',
                cached: false,
            });
            const reports = yield* Effect.forEach(
                ['old-category', 'new-category', 'removed-category'],
                label =>
                    prepareReport({
                        config: changed,
                        mode: 'diff',
                        cached: true,
                        labels: Option.some([label]),
                    }),
            );
            expect(
                reports.map(report => ({
                    count: report.count,
                    after: report.toStats[0].cases,
                    before: Option.map(
                        report.fromStats,
                        ([summary]) => summary.cases,
                    ),
                })),
            ).toEqual([
                // Aggregates ignore label filters.
                {count: 0, after: 1, before: Option.some(2)},
                {count: 1, after: 1, before: Option.some(2)},
                {count: 1, after: 1, before: Option.some(2)},
            ]);
        }).pipe(Effect.scoped, Effect.provide(services)),
);
