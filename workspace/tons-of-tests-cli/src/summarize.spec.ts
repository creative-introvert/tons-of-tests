import {NodeServices} from '@effect/platform-node';
import * as PT from '@creative-introvert/tons-of-tests';
import {expect, it} from '@effect/vitest';
import colors from 'ansi-colors';
import {
    Console,
    Effect,
    Layer,
    Option,
    Ref,
    Schema,
    Sink,
    Stdio,
    Stream,
} from 'effect';

import {_commit} from './commit.js';
import {effectNoDeps} from './index.js';
import {prepareReport} from './test-run.js';

const services = Layer.merge(
    PT.TestRepository.TestRepository.TestLayer,
    NodeServices.layer,
);
const config = {
    dbPath: ':memory:',
    testSuite: {
        name: 'summary',
        schemas: {
            testCase: {input: Schema.Finite, expected: Schema.Finite},
        },
        evaluations: {
            result: {
                schemas: {result: Schema.Finite, expected: Schema.Finite},
                evaluate: (output: number, expected: number) =>
                    Effect.succeed({
                        result: output,
                        expected,
                        label: output === expected ? 'TP' : 'FP',
                    }),
                aggregates: [PT.Classify.precision()] as const,
            },
        },
        testCases: [
            {input: 1, expected: 2},
            {input: 2, expected: 3},
            {input: 3, expected: 4},
        ],
        program: (input: number) => Effect.succeed(input + 1),
    },
};

/** Summaries as plain values; `format` functions don't compare by value. */
const view = (summaries: ReadonlyArray<PT.Test.EvaluationSummary>) =>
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
    'run, commit, and cached summary retain the results and aggregates',
    () =>
        Effect.gen(function* () {
            const first = yield* prepareReport({
                mode: 'summarize',
                config,
                cached: false,
            });
            yield* _commit({config});
            const second = yield* prepareReport({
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
                counts: [first.count, second.count, cached.count],
                after: [first.after, second.after, cached.after].map(view),
                before: [first.before, second.before, cached.before],
                cachedOutput: yield* cached.chunks.pipe(Stream.runCollect),
            }).toEqual({
                counts: [3, 3, 3],
                after: Array.from({length: 3}, () => [
                    {
                        evaluation: 'result',
                        cases: 3,
                        aggregates: {precision: 1},
                    },
                ]),
                before: Array.from({length: 3}, () => Option.none()),
                cachedOutput: yield* second.chunks.pipe(Stream.runCollect),
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect('label filters leave stored results intact', () =>
    Effect.gen(function* () {
        const repository = yield* PT.TestRepository.TestRepository;
        const {run} = yield* prepareReport({
            mode: 'summarize',
            config,
            cached: false,
        });
        const before = yield* repository
            .getTestResultsStream(run, config.testSuite)
            .pipe(Stream.runCollect);
        const filtered = yield* prepareReport({
            mode: 'summarize',
            config,
            cached: true,
            labels: Option.some(['FP']),
        });
        expect({
            visible: filtered.count,
            saved: yield* repository
                .getTestResultsStream(run, config.testSuite)
                .pipe(Stream.runCollect),
        }).toEqual({visible: 0, saved: before});
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'filters rows and aggregates while keeping the full cache; aggregates ignore labels',
    () =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            const hits = yield* Ref.make(0);
            const expected = {budget: 100, need: 2};
            const classify = PT.Classify.makeClassify({
                isEqual: Schema.toEquivalence(Schema.Finite),
            });
            const field = (key: keyof typeof expected) => ({
                schemas: {result: Schema.Finite, expected: Schema.Finite},
                evaluate: (output: typeof expected, target: typeof expected) =>
                    Effect.succeed({
                        result: output[key],
                        expected: target[key],
                        label: classify(output[key], target[key]),
                    }),
                aggregates: [
                    PT.Label.count({label: 'TP'}),
                    PT.Label.count({label: 'FP'}),
                ] as const,
            });
            const grouped = {
                dbPath: ':memory:',
                testSuite: {
                    name: 'grouped-summary',
                    testCases: [
                        {input: 'call-1', expected, tags: ['enterprise', 'de']},
                        {input: 'call-2', expected, tags: ['smb', 'de']},
                    ],
                    program: (_: string) =>
                        Ref.update(hits, n => n + 1).pipe(
                            Effect.as({budget: 80, need: 2}),
                        ),
                    evaluations: {budget: field('budget'), need: field('need')},
                    schemas: {
                        testCase: {
                            input: Schema.String,
                            expected: Schema.Struct({
                                budget: Schema.Finite,
                                need: Schema.Finite,
                            }),
                        },
                    },
                },
            };
            const filtered = yield* prepareReport({
                mode: 'summarize',
                config: grouped,
                cached: false,
                evaluations: Option.some(['budget']),
                labels: Option.some(['FP']),
                orTags: Option.some(['enterprise', 'missing']),
                andTags: Option.some(['enterprise', 'de']),
            });
            const cached = yield* prepareReport({
                mode: 'summarize',
                config: grouped,
                cached: true,
            });
            const hidden = yield* prepareReport({
                mode: 'summarize',
                config: grouped,
                cached: true,
                labels: Option.some(['TN']),
            });
            const saved = yield* repository
                .getTestResultsStream(cached.run, grouped.testSuite)
                .pipe(Stream.runCollect);
            expect({
                calls: yield* Ref.get(hits),
                visible: {count: filtered.count, after: view(filtered.after)},
                saved: saved.map(row => [
                    row.input,
                    row.evaluation,
                    row.result,
                    row.expected,
                    row.label,
                ]),
                cached: {count: cached.count, after: view(cached.after)},
                hidden: {count: hidden.count, after: view(hidden.after)},
            }).toEqual({
                calls: 2,
                visible: {
                    count: 1,
                    after: [
                        {
                            evaluation: 'budget',
                            cases: 1,
                            aggregates: {'count:TP': 0, 'count:FP': 1},
                        },
                    ],
                },
                saved: [
                    ['call-1', 'budget', 80, 100, 'FP'],
                    ['call-1', 'need', 2, 2, 'TP'],
                    ['call-2', 'budget', 80, 100, 'FP'],
                    ['call-2', 'need', 2, 2, 'TP'],
                ],
                cached: {count: 4, after: view(hidden.after)},
                hidden: {
                    count: 0,
                    after: [
                        {
                            evaluation: 'budget',
                            cases: 2,
                            aggregates: {'count:TP': 0, 'count:FP': 2},
                        },
                        {
                            evaluation: 'need',
                            cases: 2,
                            aggregates: {'count:TP': 2, 'count:FP': 0},
                        },
                    ],
                },
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'running again after a commit leaves the saved snapshot unchanged',
    () =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            yield* prepareReport({mode: 'summarize', config, cached: false});
            yield* _commit({config});
            const snapshot = Option.getOrThrow(
                yield* repository.getBaselineTestRun({
                    name: 'summary',
                    variant: 'default',
                }),
            );
            const before = yield* repository
                .getTestResultsStream(snapshot, config.testSuite)
                .pipe(Stream.runCollect);
            yield* prepareReport({mode: 'summarize', config, cached: false});
            expect(
                yield* repository
                    .getTestResultsStream(snapshot, config.testSuite)
                    .pipe(Stream.runCollect),
            ).toEqual(before);
        }).pipe(Effect.scoped, Effect.provide(services)),
);

const person = (calls: Ref.Ref<number>) => {
    const value = {
        schemas: {result: Schema.Finite, expected: Schema.Finite},
        evaluate: (output: number, expected: number) =>
            Effect.succeed({
                result: output,
                expected,
                label: output === expected ? 'TP' : 'FP',
                score: Math.abs(output - expected),
            }),
    };
    return {
        dbPath: ':memory:',
        testSuite: {
            name: 'person',
            schemas: {
                testCase: {input: Schema.Finite, expected: Schema.Finite},
            },
            testCases: [{input: 30, expected: 32}],
            program: (input: number) =>
                Ref.update(calls, n => n + 1).pipe(Effect.as(input)),
            evaluations: {
                ageError: {...value, aggregates: [PT.Score.median()] as const},
                occupation: {
                    ...value,
                    aggregates: [PT.Classify.precision()] as const,
                },
            },
        },
    };
};

/** Runs a command and returns its `Stdio` and `Console.log` output in order, without colors. */
const capture = Effect.fnUntraced(function* <E, R>(
    effect: Effect.Effect<void, E, R>,
) {
    const chunks: string[] = [];
    const stdout = Stdio.layerTest({
        stdout: () =>
            Sink.forEach(chunk =>
                Effect.sync(() => {
                    chunks.push(String(chunk));
                }),
            ),
    });
    const log: Console.Console = Object.assign(Object.create(console), {
        log: (...args: ReadonlyArray<unknown>) => {
            chunks.push(`${args.map(String).join(' ')}\n`);
        },
    });
    yield* effect.pipe(
        Effect.provideService(Console.Console, log),
        Effect.provide(stdout),
    );
    return colors.unstyle(chunks.join(''));
});

/** Cells of the rows of the last table titled `title`, from its header on. */
const tableAfter = (output: string, title: string) =>
    output
        .slice(output.lastIndexOf(title) + title.length)
        .split('\n')
        .filter(line => line.startsWith('│'))
        .map(line =>
            line
                .split('│')
                .slice(1, -1)
                .map(cell => cell.trim()),
        );

it.effect(
    'summarize --evaluations shows only the selected rows and summaries',
    () =>
        Effect.gen(function* () {
            const calls = yield* Ref.make(0);
            const config = person(calls);
            const output = yield* capture(
                effectNoDeps(config, [
                    'node',
                    'suite',
                    'summarize',
                    '--evaluations',
                    'ageError',
                ]),
            );
            expect({
                occupation: output.includes('occupation'),
                stats: tableAfter(output, 'STATS'),
            }).toEqual({
                occupation: false,
                stats: [
                    ['evaluation', 'cases', 'median'],
                    ['ageError', '1', '2'],
                ],
            });
        }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
    'summarize --evaluations fails for an unknown name before running the program',
    () =>
        Effect.gen(function* () {
            const calls = yield* Ref.make(0);
            const error = yield* effectNoDeps(person(calls), [
                'node',
                'suite',
                'summarize',
                '--evaluations',
                'missing',
            ]).pipe(Effect.provide(Stdio.layerTest({})), Effect.flip);
            expect({tag: error._tag, calls: yield* Ref.get(calls)}).toEqual({
                tag: 'InvalidCommandOptions',
                calls: 0,
            });
        }).pipe(Effect.provide(services)),
);

it.effect(
    'after removing a committed evaluation, summarize --cached explains it, summarize reruns, and diff fails on the baseline',
    () =>
        Effect.gen(function* () {
            const repository = yield* PT.TestRepository.TestRepository;
            const calls = yield* Ref.make(0);
            const before = person(calls);
            const run = (
                config: typeof before | typeof after,
                args: ReadonlyArray<string>,
            ) =>
                effectNoDeps(config, ['node', 'suite', ...args]).pipe(
                    Effect.provide(Stdio.layerTest({})),
                );
            const {occupation: _, ...evaluations} =
                before.testSuite.evaluations;
            const after = {
                ...before,
                testSuite: {...before.testSuite, evaluations},
            };
            yield* run(before, ['summarize']);
            yield* run(before, ['commit']);
            const baseline = Option.getOrThrow(
                yield* repository.getBaselineTestRun({
                    name: 'person',
                    variant: 'default',
                }),
            );
            const snapshots = yield* repository.listTestRuns({
                name: 'person',
                limit: 100,
            });
            const cached = yield* run(after, ['summarize', '--cached']).pipe(
                Effect.flip,
            );
            yield* run(after, ['summarize']);
            const diff = yield* run(after, ['diff']).pipe(Effect.flip);
            expect({
                cached: [
                    cached._tag,
                    'message' in cached ? cached.message : undefined,
                ],
                diff:
                    diff._tag === 'TestEvaluationNotFound'
                        ? [diff.store, diff.testRunId]
                        : diff._tag,
                calls: yield* Ref.get(calls),
                snapshots: yield* repository.listTestRuns({
                    name: 'person',
                    limit: 100,
                }),
            }).toEqual({
                cached: [
                    'InvalidCommandOptions',
                    'person / default: the cached attempt has results for evaluation "occupation", which the suite no longer defines. Run without --cached.',
                ],
                diff: ['snapshot', baseline.id],
                // The first summarize, the summarize without --cached, and diff.
                calls: 3,
                snapshots,
            });
        }).pipe(Effect.provide(services)),
);
