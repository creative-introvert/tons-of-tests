import {expect, it} from '@effect/vitest';
import colors from 'ansi-colors';
import {Effect, Option, Schema} from 'effect';

import * as Aggregate from '../Aggregate.js';
import * as Label from '../Label.js';
import * as Measure from '../Measure.js';
import * as Show from '../Show.js';
import type {RunStats} from '../Show.js';
import * as Test from '../Test.js';
import type {EvaluationStats, ResultGroup} from '../Test.js';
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
    ): EvaluationStats[] => [
        {
            group: {_tag: 'All'},
            evaluation: 'ageError',
            cases: 3,
            aggregates: [
                aggregate('median', Option.some(median)),
                aggregate('count', Option.some(3)),
            ],
        },
        {
            group: {_tag: 'All'},
            evaluation: 'occupation',
            cases: 3,
            aggregates: [
                aggregate('precision', precision),
                aggregate('count', Option.some(0)),
            ],
        },
    ];
    const output = Show.runStats({
        stats: [
            {
                suite: 'suite',
                variant: 'A',
                source: 'snapshot',
                removed: false,
                stats: Option.some({
                    run: {
                        id: 7,
                        suite: 'suite',
                        variant: 'A',
                        store: 'snapshot',
                        state: 'Complete',
                    },
                    evaluations: evaluations(1.5, Option.some(0.5)),
                }),
            },
            {
                suite: 'suite',
                variant: 'B',
                source: 'cache',
                removed: false,
                stats: Option.some({
                    run: {
                        id: 3,
                        suite: 'suite',
                        variant: 'B',
                        store: 'cache',
                        state: 'Complete',
                    },
                    evaluations: evaluations(2, Option.none()),
                }),
            },
            {
                suite: 'suite',
                variant: 'C',
                source: 'snapshot',
                removed: true,
                stats: Option.none(),
            },
        ],
        displayConfig: {colorize: false},
    });
    expect(output).toBe(
        [
            '┌─────────────────────────────────────────────────────────────────────────────────────────────────────────────┐',
            '│ STATS                                                                                                       │',
            '├───────┬─────────┬───────┬──────────┬──────────────────────┬────────────┬───────┬────────┬───────┬───────────┤',
            '│ suite │ variant │ run   │ source   │ status               │ evaluation │ cases │ median │ count │ precision │',
            '├───────┼─────────┼───────┼──────────┼──────────────────────┼────────────┼───────┼────────┼───────┼───────────┤',
            '│ suite │ A       │ run:7 │ snapshot │                      │ ageError   │ 3     │ 1.50   │ 3     │           │',
            '│ suite │ A       │ run:7 │ snapshot │                      │ occupation │ 3     │        │ 0     │ 0.50      │',
            '│ suite │ B       │ -     │ cache    │                      │ ageError   │ 3     │ 2      │ 3     │           │',
            '│ suite │ B       │ -     │ cache    │                      │ occupation │ 3     │        │ 0     │ -         │',
            '│ suite │ C       │ -     │ snapshot │ removed, no baseline │ -          │ -     │ -      │ -     │ -         │',
            '└───────┴─────────┴───────┴──────────┴──────────────────────┴────────────┴───────┴────────┴───────┴───────────┘',
            '',
        ].join('\n'),
    );
});

it.each([
    {valence: POSITIVE, from: 1, to: 2, delta: colors.green('1')},
    {valence: POSITIVE, from: 2, to: 1, delta: colors.red('-1')},
    {valence: NEGATIVE, from: 1, to: 2, delta: colors.red('1')},
    {valence: NEGATIVE, from: 2, to: 1, delta: colors.green('-1')},
    {valence: NEUTRAL, from: 1, to: 2, delta: '1'},
    {valence: POSITIVE, from: 1, to: 1, delta: '0'},
] as const)(
    'colors Δ from $from to $to with valence $valence',
    ({valence, from, to, delta}) => {
        const stats = (value: number): EvaluationStats[] => [
            {
                group: {_tag: 'All'},
                evaluation: 'judge',
                cases: 1,
                aggregates: [aggregate('mean', Option.some(value), valence)],
            },
        ];
        const output = Show.diffStats({
            from: Option.some(stats(from)),
            to: stats(to),
        });
        expect(lastRow(output)).toEqual([
            'judge',
            'mean',
            String(from),
            String(to),
            delta,
        ]);
    },
);

const valueStats = (value: Option.Option<number>): EvaluationStats[] => [
    {
        group: {_tag: 'All'},
        evaluation: 'judge',
        cases: 1,
        aggregates: [aggregate('mean', value, POSITIVE)],
    },
];

it.each([
    {
        case: 'no from value',
        from: Option.some(valueStats(Option.none())),
        to: Option.some(1),
        cells: ['-', '1', '-'],
    },
    {
        case: 'no to value',
        from: Option.some(valueStats(Option.some(1))),
        to: Option.none(),
        cells: ['1', '-', '-'],
    },
    {
        case: 'no baseline',
        from: Option.none(),
        to: Option.some(1),
        cells: ['-', '1', '-'],
    },
])('shows - for Δ when a side has no value: $case', ({from, to, cells}) => {
    const output = Show.diffStats({from, to: valueStats(to)});
    expect(lastRow(output)).toEqual(['judge', 'mean', ...cells]);
});

it("matches each evaluation's own baseline when evaluations share an aggregate name", () => {
    const stats = (quality: number, latency: number): EvaluationStats[] => [
        {
            group: {_tag: 'All'},
            evaluation: 'quality',
            cases: 1,
            aggregates: [aggregate('mean', Option.some(quality))],
        },
        {
            group: {_tag: 'All'},
            evaluation: 'latency',
            cases: 1,
            aggregates: [aggregate('mean', Option.some(latency))],
        },
    ];
    const output = Show.diffStats({
        from: Option.some(stats(1, 10)),
        to: stats(2, 30),
    });
    expect(rows(output).slice(-2)).toEqual([
        ['quality', 'mean', '1', '2', '1'],
        ['latency', 'mean', '10', '30', '20'],
    ]);
});

/** Stats of one `judge` evaluation over `group`, with a `mean` of `value`. */
const judge = (group: ResultGroup, value: number): EvaluationStats => ({
    group,
    evaluation: 'judge',
    cases: 1,
    aggregates: [aggregate('mean', Option.some(value))],
});

/** Data rows, without the title and header. */
const dataRows = (output: string) => rows(output).slice(2);

it('Show.stats labels each group in list order', () => {
    const output = Show.stats({
        stats: [
            judge({_tag: 'All'}, 1),
            judge({_tag: 'Tag', tag: 'de'}, 1),
            judge({_tag: 'TagSet', tags: ['de', 'enterprise']}, 1),
            judge({_tag: 'Untagged'}, 1),
        ],
    });
    expect(dataRows(output).map(([group]) => group)).toEqual([
        '(all)',
        'de',
        'de,enterprise',
        '(untagged)',
    ]);
});

it('Show.diffStats matches groups and lists groups found only in from last', () => {
    const output = Show.diffStats({
        from: Option.some([
            judge({_tag: 'All'}, 1),
            judge({_tag: 'Tag', tag: 'old'}, 4),
        ]),
        to: [judge({_tag: 'All'}, 2), judge({_tag: 'Tag', tag: 'new'}, 3)],
    });
    expect(dataRows(output)).toEqual([
        ['(all)', 'judge', 'mean', '1', '2', '1'],
        ['new', 'judge', 'mean', '-', '3', '-'],
        ['old', 'judge', 'mean', '4', '-', '-'],
    ]);
});

it.each<{group: ResultGroup; hasGroupColumn: boolean}>([
    {group: {_tag: 'All'}, hasGroupColumn: false},
    {group: {_tag: 'Untagged'}, hasGroupColumn: true},
])(
    'Show.runStats has a group column: $hasGroupColumn for $group._tag',
    ({group, hasGroupColumn}) => {
        const output = Show.runStats({
            stats: [
                {
                    suite: 'suite',
                    variant: 'A',
                    source: 'cache',
                    removed: false,
                    stats: Option.some({
                        run: {
                            id: 1,
                            suite: 'suite',
                            variant: 'A',
                            store: 'cache',
                            state: 'Complete',
                        },
                        evaluations: [judge({_tag: 'All'}, 1), judge(group, 1)],
                    }),
                },
            ],
        });
        const header = (rows(output)[1] ?? []).map(cell =>
            colors.unstyle(cell).trim(),
        );
        expect(header.includes('group')).toBe(hasGroupColumn);
    },
);

/** Stats of one `judge` evaluation after one `TP` result with `measure`. */
const computeStats = Effect.fnUntraced(function* (
    {unit, aggregate}: {unit?: string; aggregate: Aggregate.Aggregate},
    measure: number,
) {
    const stats = yield* Test.makeRunStats({
        name: 'suite',
        evaluations: {
            judge: {
                schemas: {actual: Schema.Null, expected: Schema.Null},
                ...(unit === undefined ? {} : {unit}),
                evaluate: () =>
                    Effect.succeed({actual: null, expected: null, label: 'TP'}),
                aggregates: [aggregate],
            },
        },
    });
    stats.add({
        id: 'id',
        caseHash: 'hash',
        evaluation: 'judge',
        caseIndex: 0,
        label: 'TP',
        measure,
        input: null,
        actual: null,
        expected: null,
        tags: [],
    });
    return stats.finish();
});

it.effect.each<{
    case: string;
    unit?: string;
    aggregate: Aggregate.Aggregate;
    cell: string;
}>([
    {
        case: "an aggregate uses its evaluation's unit",
        unit: '%',
        aggregate: Measure.mean(),
        cell: '2.50 %',
    },
    {
        case: 'no unit',
        aggregate: Measure.mean(),
        cell: '2.50',
    },
    {
        case: "an aggregate with no unit ignores its evaluation's unit",
        unit: '%',
        aggregate: Label.share({label: 'TP'}),
        cell: '1.00',
    },
    {
        case: "an aggregate's own unit replaces its evaluation's unit",
        unit: '%',
        aggregate: Aggregate.make({
            name: 'sum',
            unit: 'ms',
            initial: () => 0,
            step: (total, {measure = 0}) => total + measure,
            finish: total => Option.some(total),
        }),
        cell: '2.50 ms',
    },
    {
        case: 'a custom format receives the unit',
        unit: '$',
        aggregate: Measure.mean({
            format: (value, unit) => `${unit}${value.toFixed(2)}`,
        }),
        cell: '$2.50',
    },
])('shows the unit in STATS: $case', ({unit, aggregate, cell}) =>
    Effect.gen(function* () {
        const stats = yield* computeStats(
            unit === undefined ? {aggregate} : {unit, aggregate},
            2.5,
        );
        expect(lastRow(Show.stats({stats})).at(-1)).toBe(cell);
    }),
);

it.effect('shows from, to, and Δ with the format given to Aggregate.make', () =>
    Effect.gen(function* () {
        const latency = Aggregate.make({
            name: 'latency',
            unit: 'ms',
            format: (value, unit) => `${value} ${unit}`,
            initial: () => 0,
            step: (total, {measure = 0}) => total + measure,
            finish: total => Option.some(total),
        });
        const output = Show.diffStats({
            from: Option.some(yield* computeStats({aggregate: latency}, 10)),
            to: yield* computeStats({aggregate: latency}, 12),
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

const describedStats: EvaluationStats[] = [
    {
        group: {_tag: 'All'},
        evaluation: 'quality',
        description: 'How good the answer is.',
        cases: 1,
        aggregates: [
            {
                ...aggregate('mean', Option.some(1)),
                description: 'Average score.',
            },
            aggregate('count', Option.some(1)),
        ],
    },
    {
        group: {_tag: 'All'},
        evaluation: 'latency',
        cases: 1,
        aggregates: [aggregate('mean', Option.some(2))],
    },
];

const describedRows = [
    ['quality', '', 'How good the answer is.'],
    ['quality', 'mean', 'Average score.'],
];

it.each([
    {name: 'Show.stats', show: () => Show.stats({stats: describedStats})},
    {
        name: 'Show.diffStats',
        show: () => Show.diffStats({from: Option.none(), to: describedStats}),
    },
])('$name lists described evaluations and aggregates in LEGEND', ({show}) => {
    expect(legendRows(show())).toEqual(describedRows);
});

it('Show.runStats lists each LEGEND row once across runs', () => {
    const run = (variant: string): RunStats => ({
        suite: 'suite',
        variant,
        source: 'cache',
        removed: false,
        stats: Option.some({
            run: {
                id: 1,
                suite: 'suite',
                variant,
                store: 'cache',
                state: 'Complete',
            },
            evaluations: describedStats,
        }),
    });
    expect(legendRows(Show.runStats({stats: [run('A'), run('B')]}))).toEqual(
        describedRows,
    );
});

/** Rows of the LEGEND table, without its title and header. */
const legendRows = (output: string) => {
    const all = rows(output);
    const title = all.findIndex(
        ([cell]) => colors.unstyle(cell ?? '') === 'LEGEND',
    );
    return title === -1 ? [] : all.slice(title + 2);
};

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
