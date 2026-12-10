import {NodeServices} from '@effect/platform-node';
import {expect, it} from '@effect/vitest';
import colors from 'ansi-colors';
import {Effect, Option, Schema, Stream} from 'effect';

import * as Classify from '../Classify.js';
import * as Label from '../Label.js';
import * as Show from '../Show.js';
import type {TestResult, TestResultComparison} from '../Test.js';
import type {TestRun} from '../Test.repository.js';
import {NEGATIVE} from '../Valence.js';

const suite = {
    name: 'colors',
    schemas: {testCase: {input: Schema.Finite}},
    evaluations: {
        error: {
            schemas: {actual: Schema.Finite, expected: Schema.Finite},
            valence: NEGATIVE,
            evaluate: (output: number, expected: number) =>
                Effect.succeed({actual: output, expected, label: 'TP'}),
            aggregates: [
                Classify.precision(),
                Label.count({label: 'timeout', valence: NEGATIVE}),
            ] as const,
        },
    },
};

const result = (
    overrides: Partial<TestResult<number, number, number>> = {},
): TestResult<number, number, number> => ({
    id: 'id',
    caseHash: 'case',
    evaluation: 'error',
    caseIndex: 0,
    label: 'TP',
    input: 1,
    actual: 1,
    expected: 1,
    tags: [],
    ...overrides,
});

/** Rows of a prepared table as cells keyed by column header, keeping colors. */
const readTable = <E1, E2, R>(
    prepared: Effect.Effect<
        {readonly chunks: Stream.Stream<string, E1>},
        E2,
        R
    >,
) =>
    Effect.gen(function* () {
        const {chunks} = yield* prepared;
        const text = (yield* Stream.runCollect(chunks)).join('');
        const border = colors.gray('│');
        const lines = text
            .split('\n')
            .filter(line => line.startsWith(border))
            .map(line =>
                line
                    .split(border)
                    .slice(1, -1)
                    .map(cell => cell.trim()),
            );
        // Title, header, rows, header.
        const header = lines[1].map(cell => colors.unstyle(cell).trim());
        return lines
            .slice(2, -1)
            .map(row =>
                Object.fromEntries(
                    header.map((label, index) => [label, row[index]]),
                ),
            );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect.each([
    {
        source: 'Label.count',
        label: 'timeout',
        matched: colors.red,
        fresh: colors.yellow,
    },
    {source: 'default', label: 'TP', matched: colors.green, fresh: colors.blue},
    {source: 'default', label: 'FN', matched: colors.red, fresh: colors.yellow},
    {
        source: 'custom label',
        label: 'refused',
        matched: (text: string) => text,
        fresh: colors.cyan,
    },
])(
    'colors label $label by its valence from $source',
    ({label, matched, fresh}) =>
        Effect.gen(function* () {
            const rows = yield* readTable(
                Show.prepareResults(
                    Stream.make(
                        {
                            result: result({label}),
                            baselineResult: Option.some(result({label})),
                        },
                        {
                            result: result({label}),
                            baselineResult: Option.none(),
                        },
                    ),
                    {suite, hasBaseline: true},
                ),
            );
            expect(rows.map(row => row.label)).toEqual([
                matched(label),
                fresh(label),
            ]);
        }),
);

const run: TestRun = {
    id: 1,
    suite: 'colors',
    variant: 'A',
    store: 'snapshot',
    state: 'Complete',
};

it.effect('shows each row’s exact measure and baseline measure', () =>
    Effect.gen(function* () {
        const rows = yield* readTable(
            Show.prepareResults(
                Stream.make(
                    {
                        result: result({measure: 0}),
                        baselineResult: Option.some(result({measure: 1e-9})),
                    },
                    {
                        result: result(),
                        baselineResult: Option.some(result({measure: 2})),
                    },
                    {
                        result: result({measure: 1e-9}),
                        baselineResult: Option.none(),
                    },
                ),
                {suite, hasBaseline: true},
            ),
        );
        expect(rows.map(row => [row.measure, row['baseline measure']])).toEqual(
            [
                ['0', '1e-9'],
                ['', '2'],
                ['1e-9', ''],
            ],
        );
    }),
);

it.effect.each<{
    name: string;
    comparison: TestResultComparison<TestResult<number, number, number>>;
    cells: [from: string, to: string, delta: string];
}>([
    {
        name: 'a lower error',
        comparison: {
            _tag: 'Matched',
            from: result({measure: 3}),
            to: result({measure: 0}),
            changed: true,
        },
        cells: ['3', '0', colors.green('-3')],
    },
    {
        name: 'a higher error',
        comparison: {
            _tag: 'Matched',
            from: result({measure: 1e-9}),
            to: result({measure: 1}),
            changed: true,
        },
        cells: ['1e-9', '1', colors.red('1.00')],
    },
    {
        name: 'an added row',
        comparison: {_tag: 'OnlyTo', to: result({measure: 1})},
        cells: ['-', '1', ''],
    },
    {
        name: 'a removed row',
        comparison: {_tag: 'OnlyFrom', from: result({measure: 2})},
        cells: ['2', '-', ''],
    },
    {
        name: 'a side without a measure',
        comparison: {
            _tag: 'Matched',
            from: result(),
            to: result({measure: 1}),
            changed: true,
        },
        cells: ['', '1', ''],
    },
])(
    'shows from measure, to measure, and Δ measure for $name',
    ({comparison, cells}) =>
        Effect.gen(function* () {
            const [row] = yield* readTable(
                Show.prepareComparison(Stream.make(comparison), {
                    from: Option.some(run),
                    to: run,
                    suite,
                }),
            );
            expect([
                row['from measure'],
                row['to measure'],
                row['Δ measure'],
            ]).toEqual(cells);
        }),
);

const msSuite = {
    ...suite,
    evaluations: {error: {...suite.evaluations.error, unit: 'ms'}},
};

it.effect('shows the unit after each measure and baseline measure', () =>
    Effect.gen(function* () {
        const rows = yield* readTable(
            Show.prepareResults(
                Stream.make(
                    {
                        result: result({measure: 1e-9}),
                        baselineResult: Option.some(result({measure: 2})),
                    },
                    {
                        result: result(),
                        baselineResult: Option.none(),
                    },
                ),
                {suite: msSuite, hasBaseline: true},
            ),
        );
        expect(rows.map(row => [row.measure, row['baseline measure']])).toEqual(
            [
                ['1e-9 ms', '2 ms'],
                ['', ''],
            ],
        );
    }),
);

it.effect('shows the unit after from measure, to measure, and Δ measure', () =>
    Effect.gen(function* () {
        const [row] = yield* readTable(
            Show.prepareComparison(
                Stream.make({
                    _tag: 'Matched' as const,
                    from: result({measure: 3}),
                    to: result({measure: 0}),
                    changed: true,
                }),
                {from: Option.some(run), to: run, suite: msSuite},
            ),
        );
        expect([
            row['from measure'],
            row['to measure'],
            row['Δ measure'],
        ]).toEqual(['3 ms', '0 ms', colors.green('-3 ms')]);
    }),
);

it.effect('shows an added row’s label in the new-result colors', () =>
    Effect.gen(function* () {
        const [row] = yield* readTable(
            Show.prepareComparison(
                Stream.make({_tag: 'OnlyTo' as const, to: result()}),
                {from: Option.some(run), to: run, suite},
            ),
        );
        expect(row['to label']).toBe(colors.blue('TP'));
    }),
);
