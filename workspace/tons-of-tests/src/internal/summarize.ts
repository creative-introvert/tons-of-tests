import colors from 'ansi-colors';
import {Effect, FileSystem, Option, Schema, Stream} from 'effect';

import type {DisplayConfig} from '../DisplayConfig.js';
import type {
    EvaluationsBound,
    TestResult,
    TestResultComparison,
} from '../Test.js';
import type {TestResultSchemas, TestRun} from '../Test.repository.js';
import {NEUTRAL, type Valence} from '../Valence.js';
import {defaultValence} from './Classify.js';
import {
    colorChange,
    formatNumber,
    showBorder,
    showHeader,
    showRow,
    showTitle,
} from './common.js';
import {makeDefault, showLabel} from './DisplayConfig.js';
import {formatDiff} from './format-diff.js';
import {diff} from './lib/jsondiffpatch/index.js';
import {makeResultCodec} from './Test.serialization.js';

type Suite<I> = TestResultSchemas<I, EvaluationsBound> & {
    readonly name: string;
};

/**
 * Looks up valences by evaluation. A label takes its valence from its
 * evaluation's `Label.count` or `Label.share` aggregate, else from the defaults.
 */
const makeValences = (evaluations: EvaluationsBound) => {
    const byEvaluation = new Map(
        Object.entries(evaluations).map(([name, evaluation]) => [
            name,
            {
                score: evaluation.valence ?? NEUTRAL,
                labels: new Map(
                    evaluation.aggregates.flatMap(({label, valence}) =>
                        label === undefined || valence === undefined
                            ? []
                            : [[label, valence] as const],
                    ),
                ),
            },
        ]),
    );
    return {
        label: (evaluation: string, label: string): Valence =>
            byEvaluation.get(evaluation)?.labels.get(label) ??
            defaultValence(label),
        score: (evaluation: string): Valence =>
            byEvaluation.get(evaluation)?.score ?? NEUTRAL,
    };
};

const showJson = (value: unknown): string[] =>
    JSON.stringify(value, null, 2).split('\n');

const showScore = (result: {readonly score?: number}): string =>
    result.score === undefined ? '' : String(result.score);

const showDiff = (expected: unknown, result: unknown): string[] =>
    formatDiff(diff(expected, result))?.split('\n') ?? [];

const measureRow = (
    widths: number[],
    row: ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
) =>
    widths.map((width, index) => {
        for (const value of row[index][1])
            width = Math.max(width, colors.unstyle(value).length);
        return width;
    });

const decodeRow = Schema.decodeUnknownEffect(
    Schema.fromJsonString(
        Schema.Array(
            Schema.Tuple([Schema.String, Schema.Array(Schema.String)]),
        ),
    ),
);

/**
 * Format rows once into a temporary file, then read them back with final column widths.
 * Reads every row before it returns; callers may fold rows as they pass.
 * Use inside Effect.scoped; the returned chunks remain readable until that scope closes.
 * Each chunk ends in a newline. Conversion failures fail report preparation.
 * A result without `previousTestResult` is new, and its label shows in the new-result colors.
 */
export const prepareSummary = Effect.fnUntraced(function* <I, E, R>(
    results: Stream.Stream<
        {
            readonly testResult: TestResult<I>;
            readonly previousTestResult: Option.Option<TestResult<I>>;
        },
        E,
        R
    >,
    {
        suite,
        displayConfig,
        hasPrevious = false,
    }: {
        suite: Suite<I>;
        displayConfig?: Partial<DisplayConfig> | undefined;
        hasPrevious?: boolean;
    },
) {
    const codec = makeResultCodec(suite, suite.name);
    const valences = makeValences(suite.evaluations);
    const cfg = {...makeDefault(), ...displayConfig};
    const labels = [
        '#/∑',
        'hash',
        'evaluation',
        'tags',
        'input',
        'expected',
        'label',
        'score',
        'diff result',
        ...(hasPrevious ? ['label₋₁', 'score₋₁', 'diff result₋₁'] : []),
    ];
    const rows = results.pipe(
        Stream.mapEffect(
            Effect.fnUntraced(function* (context) {
                const current = yield* codec.encode(context.testResult);
                const previous = Option.isSome(context.previousTestResult)
                    ? yield* codec.encode(context.previousTestResult.value)
                    : undefined;
                const showResultLabel = (
                    result: typeof current,
                    isNew: boolean,
                ) =>
                    showLabel(
                        cfg,
                        result.label,
                        valences.label(result.evaluation, result.label),
                        isNew,
                    );
                const fields: string[][] = [
                    [''],
                    [
                        (previous === undefined ? colors.green : colors.white)(
                            current.hashTestCase.slice(0, 8),
                        ),
                    ],
                    [current.evaluation],
                    [...current.tags],
                    showJson(current.input),
                    showJson(current.expected),
                    [showResultLabel(current, previous === undefined)],
                    [showScore(current)],
                    showDiff(current.expected, current.result),
                ];
                if (hasPrevious) {
                    fields.push(
                        previous === undefined
                            ? ['']
                            : [showResultLabel(previous, false)],
                        previous === undefined ? [''] : [showScore(previous)],
                        previous === undefined
                            ? []
                            : showDiff(current.expected, previous.result),
                    );
                }
                return fields.map((values, index): [string, string[]] => [
                    labels[index],
                    values,
                ]);
            }),
        ),
    );
    return yield* prepareTable(rows, {
        columns: labels.map(label => ({label})),
        title: 'SUMMARY',
        indexColumn: 0,
        displayConfig,
    });
});

/**
 * Show added and removed results with `-` where the other side is missing.
 * `Δ score` is `to - from`, colored by the evaluation's valence. It stays empty
 * when either side is missing or has no score. Added rows show the `to` label
 * in the new-result colors.
 * Reads every row before it returns; callers may fold rows as they pass.
 * Prepare and consume the chunks inside `Effect.scoped` so temporary files stay available.
 */
export const prepareComparison = Effect.fnUntraced(function* <I, E, R>(
    comparisons: Stream.Stream<TestResultComparison<TestResult<I>>, E, R>,
    {
        from,
        to,
        suite,
        displayConfig,
    }: {
        from: Option.Option<TestRun>;
        to: TestRun;
        suite: Suite<I>;
        displayConfig?: Partial<DisplayConfig> | undefined;
    },
) {
    const cfg = {...makeDefault(), ...displayConfig};
    const codec = makeResultCodec(suite, suite.name);
    const valences = makeValences(suite.evaluations);
    const labels = [
        '#/∑',
        'change',
        'evaluation',
        'input',
        'from label',
        'from score',
        'from expected',
        'from result',
        'to label',
        'to score',
        'Δ score',
        'to expected',
        'to result',
    ];
    const rows = comparisons.pipe(
        Stream.mapEffect(
            Effect.fnUntraced(function* (comparison) {
                const before =
                    comparison._tag === 'OnlyTo'
                        ? undefined
                        : yield* codec.encode(comparison.from);
                const after =
                    comparison._tag === 'OnlyFrom'
                        ? undefined
                        : yield* codec.encode(comparison.to);
                const evaluation =
                    comparison._tag === 'OnlyFrom'
                        ? comparison.from.evaluation
                        : comparison.to.evaluation;
                const showSide = (
                    side: typeof before,
                    isNew: boolean,
                ): [string, string, string, string] =>
                    side === undefined
                        ? ['-', '-', '-', '-']
                        : [
                              showLabel(
                                  cfg,
                                  side.label,
                                  valences.label(evaluation, side.label),
                                  isNew,
                              ),
                              showScore(side),
                              JSON.stringify(side.expected, null, 2),
                              JSON.stringify(side.result, null, 2),
                          ];
                const [fromLabel, fromScore, fromExpected, fromResult] =
                    showSide(before, false);
                const [toLabel, toScore, toExpected, toResult] = showSide(
                    after,
                    comparison._tag === 'OnlyTo',
                );
                const delta =
                    before?.score === undefined || after?.score === undefined
                        ? ''
                        : colorChange(
                              cfg,
                              after.score - before.score,
                              valences.score(evaluation),
                              formatNumber(after.score - before.score),
                          );
                const fields = [
                    '',
                    comparison._tag === 'OnlyFrom'
                        ? 'removed'
                        : comparison._tag === 'OnlyTo'
                          ? 'added'
                          : comparison.changed
                            ? 'changed'
                            : 'unchanged',
                    evaluation,
                    JSON.stringify((after ?? before)?.input, null, 2),
                    fromLabel,
                    fromScore,
                    fromExpected,
                    fromResult,
                    toLabel,
                    toScore,
                    delta,
                    toExpected,
                    toResult,
                ];
                return fields.map((value, index): [string, string[]] => [
                    labels[index],
                    value.split('\n'),
                ]);
            }),
        ),
    );
    const identity = (run: TestRun) =>
        `${run.name} / ${run.variant} / ${run.store === 'snapshot' ? `run:${run.id}` : 'cached attempt'}`;
    const previous = Option.match(from, {
        onNone: () => 'no baseline',
        onSome: identity,
    });
    const table = yield* prepareTable(rows, {
        columns: labels.map(label => ({label})),
        title: 'COMPARISON',
        indexColumn: 0,
        displayConfig,
    });
    return {
        ...table,
        chunks: Stream.make(`from: ${previous}\nto: ${identity(to)}\n`).pipe(
            Stream.concat(table.chunks),
        ),
    };
});

const prepareTable = Effect.fnUntraced(function* <E, R>(
    formattedRows: Stream.Stream<
        ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
        E,
        R
    >,
    {
        columns,
        title,
        indexColumn,
        displayConfig,
    }: {
        columns: {label: string}[];
        title: string;
        indexColumn: number;
        displayConfig?: Partial<DisplayConfig> | undefined;
    },
) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* fs.makeTempFileScoped({
        prefix: 'tons-of-tests-summary-',
        suffix: '.jsonl',
    });
    const cfg = {...makeDefault(), ...displayConfig};
    let widths = columns.map(column => column.label.length);
    let count = 0;
    yield* formattedRows.pipe(
        Stream.map(row => {
            const height = row.reduce(
                (height, [, values]) => Math.max(height, values.length),
                1,
            );
            const padded = row.map(
                ([label, values]) =>
                    [
                        label,
                        [
                            ...values,
                            ...Array.from(
                                {length: height - values.length},
                                () => '',
                            ),
                        ],
                    ] as const,
            );
            widths = measureRow(widths, padded);
            count++;
            return `${JSON.stringify(padded)}\n`;
        }),
        Stream.encodeText,
        Stream.run(fs.sink(path)),
    );
    if (indexColumn >= 0)
        widths[indexColumn] = Math.max(
            widths[indexColumn],
            `${count}/${count}`.length,
        );
    const header = showHeader(cfg, widths, columns);
    const start =
        showTitle(cfg, widths, colors.bold(title)) +
        header +
        showBorder(cfg, widths, 'middle');
    const end = header + showBorder(cfg, widths, 'bottom');
    const rows = fs.stream(path).pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter(line => line.length > 0),
        Stream.mapEffect(line => decodeRow(line)),
        Stream.zipWithIndex,
        Stream.map(([row, index]) => {
            const numbered = row.map(
                ([label, values], column) =>
                    [
                        label,
                        column === indexColumn
                            ? [
                                  colors.dim(`${index + 1}/${count}`),
                                  ...values.slice(1),
                              ]
                            : values,
                    ] as const,
            );
            return (
                showRow(cfg, numbered, widths, row[0][1].length) +
                showBorder(cfg, widths, 'middle')
            );
        }),
    );
    return {
        count,
        chunks: Stream.make(start).pipe(
            Stream.concat(rows),
            Stream.concat(Stream.make(end)),
        ),
    };
});
