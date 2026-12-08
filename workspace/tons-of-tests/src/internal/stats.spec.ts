import {expect, it} from '@effect/vitest';
import colors from 'ansi-colors';
import {Effect, Option, Schema} from 'effect';

import * as Aggregate from '../Aggregate.js';
import * as Show from '../Show.js';
import * as Test from '../Test.js';
import type {EvaluationSummary} from '../Test.js';
import {NEGATIVE, NEUTRAL, POSITIVE, type Valence} from '../Valence.js';
import {formatNumber} from './common.js';

const aggregate = (
    name: string,
    value: Option.Option<number>,
    valence: Valence = NEUTRAL,
) => ({name, valence, format: formatNumber, value});

it('shows one row per evaluation per run, with aggregate columns in declared order', () => {
    const evaluations = (
        median: number,
        precision: Option.Option<number>,
    ): EvaluationSummary[] => [
        {
            evaluation: 'ageError',
            cases: 3,
            aggregates: [
                aggregate('median', Option.some(median)),
                aggregate('scored', Option.some(3)),
            ],
        },
        {
            evaluation: 'occupation',
            cases: 3,
            aggregates: [
                aggregate('precision', precision),
                aggregate('scored', Option.some(0)),
            ],
        },
    ];
    const output = Show.runSummaries({
        summaries: [
            {
                name: 'suite',
                variant: 'A',
                source: 'snapshot',
                retired: false,
                summary: Option.some({
                    run: {
                        id: 7,
                        name: 'suite',
                        variant: 'A',
                        store: 'snapshot',
                        state: 'Complete',
                    },
                    evaluations: evaluations(1.5, Option.some(0.5)),
                }),
            },
            {
                name: 'suite',
                variant: 'B',
                source: 'cache',
                retired: false,
                summary: Option.some({
                    run: {
                        id: 3,
                        name: 'suite',
                        variant: 'B',
                        store: 'cache',
                        state: 'Complete',
                    },
                    evaluations: evaluations(2, Option.none()),
                }),
            },
            {
                name: 'suite',
                variant: 'C',
                source: 'snapshot',
                retired: true,
                summary: Option.none(),
            },
        ],
        displayConfig: {colorize: false},
    });
    expect(output).toBe(
        [
            '┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────┐',
            '│ RUN STATISTICS                                                                                               │',
            '├───────┬─────────┬───────┬──────────┬──────────────────────┬────────────┬───────┬────────┬────────┬───────────┤',
            '│ suite │ variant │ run   │ source   │ status               │ evaluation │ cases │ median │ scored │ precision │',
            '├───────┼─────────┼───────┼──────────┼──────────────────────┼────────────┼───────┼────────┼────────┼───────────┤',
            '│ suite │ A       │ run:7 │ snapshot │                      │ ageError   │ 3     │ 1.50   │ 3      │           │',
            '│ suite │ A       │ run:7 │ snapshot │                      │ occupation │ 3     │        │ 0      │ 0.50      │',
            '│ suite │ B       │ -     │ cache    │                      │ ageError   │ 3     │ 2      │ 3      │           │',
            '│ suite │ B       │ -     │ cache    │                      │ occupation │ 3     │        │ 0      │ -         │',
            '│ suite │ C       │ -     │ snapshot │ retired, no baseline │ -          │ -     │ -      │ -      │ -         │',
            '└───────┴─────────┴───────┴──────────┴──────────────────────┴────────────┴───────┴────────┴────────┴───────────┘',
            '',
        ].join('\n'),
    );
});

it.each([
    {valence: POSITIVE, before: 1, after: 2, delta: colors.green('1')},
    {valence: POSITIVE, before: 2, after: 1, delta: colors.red('-1')},
    {valence: NEGATIVE, before: 1, after: 2, delta: colors.red('1')},
    {valence: NEGATIVE, before: 2, after: 1, delta: colors.green('-1')},
    {valence: NEUTRAL, before: 1, after: 2, delta: '1'},
    {valence: POSITIVE, before: 1, after: 1, delta: '0'},
] as const)(
    'colors Δ from $before to $after with valence $valence',
    ({valence, before, after, delta}) => {
        const summary = (value: number): EvaluationSummary[] => [
            {
                evaluation: 'judge',
                cases: 1,
                aggregates: [aggregate('mean', Option.some(value), valence)],
            },
        ];
        const output = Show.diffStats({
            before: Option.some(summary(before)),
            after: summary(after),
        });
        expect(lastRow(output)).toEqual([
            'judge',
            'mean',
            String(before),
            String(after),
            delta,
        ]);
    },
);

const valueSummary = (value: Option.Option<number>): EvaluationSummary[] => [
    {
        evaluation: 'judge',
        cases: 1,
        aggregates: [aggregate('mean', value, POSITIVE)],
    },
];

it.each([
    {
        case: 'no before value',
        before: Option.some(valueSummary(Option.none())),
        after: Option.some(1),
        cells: ['-', '1', '-'],
    },
    {
        case: 'no after value',
        before: Option.some(valueSummary(Option.some(1))),
        after: Option.none(),
        cells: ['1', '-', '-'],
    },
    {
        case: 'no baseline',
        before: Option.none(),
        after: Option.some(1),
        cells: ['-', '1', '-'],
    },
])(
    'shows - for Δ when a side has no value: $case',
    ({before, after, cells}) => {
        const output = Show.diffStats({before, after: valueSummary(after)});
        expect(lastRow(output)).toEqual(['judge', 'mean', ...cells]);
    },
);

it("matches each evaluation's own baseline when evaluations share an aggregate name", () => {
    const summaries = (
        quality: number,
        latency: number,
    ): EvaluationSummary[] => [
        {
            evaluation: 'quality',
            cases: 1,
            aggregates: [aggregate('mean', Option.some(quality))],
        },
        {
            evaluation: 'latency',
            cases: 1,
            aggregates: [aggregate('mean', Option.some(latency))],
        },
    ];
    const output = Show.diffStats({
        before: Option.some(summaries(1, 10)),
        after: summaries(2, 30),
    });
    expect(rows(output).slice(-2)).toEqual([
        ['quality', 'mean', '1', '2', '1'],
        ['latency', 'mean', '10', '30', '20'],
    ]);
});

it.effect(
    'shows before, after, and Δ with the format given to Aggregate.make',
    () =>
        Effect.gen(function* () {
            const latency = Aggregate.make({
                name: 'latency',
                format: value => `${value} ms`,
                initial: () => 0,
                step: (total, {score = 0}) => total + score,
                finish: total => Option.some(total),
            });
            const suite = {
                name: 'suite',
                evaluations: {
                    judge: {
                        schemas: {result: Schema.Null, expected: Schema.Null},
                        evaluate: () =>
                            Effect.succeed({
                                result: null,
                                expected: null,
                                label: 'TP',
                            }),
                        aggregates: [latency] as const,
                    },
                },
            };
            const summarize = Effect.fnUntraced(function* (score: number) {
                const aggregation = yield* Test.makeRunAggregation(suite);
                aggregation.add({
                    id: 'id',
                    hashTestCase: 'hash',
                    evaluation: 'judge',
                    ordering: 0,
                    label: 'TP',
                    score,
                    input: null,
                    result: null,
                    expected: null,
                    tags: [],
                });
                return aggregation.finish();
            });
            const output = Show.diffStats({
                before: Option.some(yield* summarize(10)),
                after: yield* summarize(12),
            });
            expect(rows(output).at(-1)).toEqual([
                'judge',
                'latency',
                '10 ms',
                '12 ms',
                '2 ms',
            ]);
        }),
);

/** Cells of each table row, keeping their colors. */
const rows = (output: string) => {
    const border = colors.gray('│');
    return output
        .split('\n')
        .filter(line => line.includes(border))
        .map(line =>
            line
                .split(border)
                .slice(1, -1)
                .map(cell => cell.trim()),
        );
};

const lastRow = (output: string) => rows(output).at(-1) ?? [];
