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
            schemas: {result: Schema.Finite, expected: Schema.Finite},
            valence: NEGATIVE,
            evaluate: (output: number, expected: number) =>
                Effect.succeed({result: output, expected, label: 'TP'}),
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
    hashTestCase: 'case',
    evaluation: 'error',
    ordering: 0,
    label: 'TP',
    input: 1,
    result: 1,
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
                Show.prepareSummary(
                    Stream.make(
                        {
                            testResult: result({label}),
                            previousTestResult: Option.some(result({label})),
                        },
                        {
                            testResult: result({label}),
                            previousTestResult: Option.none(),
                        },
                    ),
                    {suite, hasPrevious: true},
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
    name: 'colors',
    variant: 'A',
    store: 'snapshot',
    state: 'Complete',
};

it.effect('shows each row’s exact score and previous score', () =>
    Effect.gen(function* () {
        const rows = yield* readTable(
            Show.prepareSummary(
                Stream.make(
                    {
                        testResult: result({score: 0}),
                        previousTestResult: Option.some(result({score: 1e-9})),
                    },
                    {
                        testResult: result(),
                        previousTestResult: Option.some(result({score: 2})),
                    },
                    {
                        testResult: result({score: 1e-9}),
                        previousTestResult: Option.none(),
                    },
                ),
                {suite, hasPrevious: true},
            ),
        );
        expect(rows.map(row => [row.score, row['score₋₁']])).toEqual([
            ['0', '1e-9'],
            ['', '2'],
            ['1e-9', ''],
        ]);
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
            from: result({score: 3}),
            to: result({score: 0}),
            changed: true,
        },
        cells: ['3', '0', colors.green('-3')],
    },
    {
        name: 'a higher error',
        comparison: {
            _tag: 'Matched',
            from: result({score: 1e-9}),
            to: result({score: 1}),
            changed: true,
        },
        cells: ['1e-9', '1', colors.red('1.00')],
    },
    {
        name: 'an added row',
        comparison: {_tag: 'OnlyTo', to: result({score: 1})},
        cells: ['-', '1', ''],
    },
    {
        name: 'a removed row',
        comparison: {_tag: 'OnlyFrom', from: result({score: 2})},
        cells: ['2', '-', ''],
    },
    {
        name: 'a side without a score',
        comparison: {
            _tag: 'Matched',
            from: result(),
            to: result({score: 1}),
            changed: true,
        },
        cells: ['', '1', ''],
    },
])('shows from score, to score, and Δ score for $name', ({comparison, cells}) =>
    Effect.gen(function* () {
        const [row] = yield* readTable(
            Show.prepareComparison(Stream.make(comparison), {
                from: Option.some(run),
                to: run,
                suite,
            }),
        );
        expect([row['from score'], row['to score'], row['Δ score']]).toEqual(
            cells,
        );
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
