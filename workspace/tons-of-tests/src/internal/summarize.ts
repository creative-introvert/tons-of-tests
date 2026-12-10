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
    withUnit,
} from './common.js';
import {makeDefault, showLabel} from './DisplayConfig.js';
import {formatDiff} from './format-diff.js';
import {diff} from './lib/jsondiffpatch/index.js';
import {makeResultCodec} from './Test.serialization.js';

type Suite<I> = TestResultSchemas<I, EvaluationsBound> & {
    readonly name: string;
};

/**
 * Looks up valences and units by evaluation. A label takes its valence from its
 * evaluation's `Label.count` or `Label.share` aggregate, else from the defaults.
 */
const makeEvaluationLookup = (evaluations: EvaluationsBound) => {
    const byEvaluation = new Map(
        Object.entries(evaluations).map(([name, evaluation]) => [
            name,
            {
                unit: evaluation.unit,
                measure: evaluation.valence ?? NEUTRAL,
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
        measure: (evaluation: string): Valence =>
            byEvaluation.get(evaluation)?.measure ?? NEUTRAL,
        unit: (evaluation: string): string | undefined =>
            byEvaluation.get(evaluation)?.unit,
    };
};

const showJson = (value: unknown): string[] =>
    JSON.stringify(value, null, 2).split('\n');

/** Keeps the exact measure, such as `1e-9`. */
const showMeasure = (
    result: {readonly measure?: number},
    unit: string | undefined,
): string =>
    result.measure === undefined ? '' : withUnit(String(result.measure), unit);

const showDiff = (expected: unknown, actual: unknown): string[] =>
    formatDiff(diff(expected, actual))?.split('\n') ?? [];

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
 * A result without `baselineResult` is new, and its label shows in the new-result colors.
 */
export const prepareResults = Effect.fnUntraced(function* <I, E, R>(
    results: Stream.Stream<
        {
            readonly result: TestResult<I>;
            readonly baselineResult: Option.Option<TestResult<I>>;
        },
        E,
        R
    >,
    {
        suite,
        displayConfig,
        hasBaseline = false,
    }: {
        suite: Suite<I>;
        displayConfig?: Partial<DisplayConfig> | undefined;
        hasBaseline?: boolean;
    },
) {
    const codec = makeResultCodec(suite, suite.name);
    const evaluations = makeEvaluationLookup(suite.evaluations);
    const cfg = {...makeDefault(), ...displayConfig};
    const labels = [
        '#/∑',
        'hash',
        'evaluation',
        'tags',
        'input',
        'expected',
        'label',
        'measure',
        'diff actual',
        ...(hasBaseline
            ? ['baseline label', 'baseline measure', 'baseline diff actual']
            : []),
    ];
    const rows = results.pipe(
        Stream.mapEffect(
            Effect.fnUntraced(function* (row) {
                const current = yield* codec.encode(row.result);
                const baseline = Option.isSome(row.baselineResult)
                    ? yield* codec.encode(row.baselineResult.value)
                    : undefined;
                const showResultLabel = (
                    result: typeof current,
                    isNew: boolean,
                ) =>
                    showLabel(
                        cfg,
                        result.label,
                        evaluations.label(result.evaluation, result.label),
                        isNew,
                    );
                const unit = evaluations.unit(current.evaluation);
                const fields: string[][] = [
                    [''],
                    [
                        (baseline === undefined ? colors.green : colors.white)(
                            current.caseHash.slice(0, 8),
                        ),
                    ],
                    [current.evaluation],
                    [...current.tags],
                    showJson(current.input),
                    showJson(current.expected),
                    [showResultLabel(current, baseline === undefined)],
                    [showMeasure(current, unit)],
                    showDiff(current.expected, current.actual),
                ];
                if (hasBaseline) {
                    fields.push(
                        baseline === undefined
                            ? ['']
                            : [showResultLabel(baseline, false)],
                        baseline === undefined
                            ? ['']
                            : [showMeasure(baseline, unit)],
                        baseline === undefined
                            ? []
                            : showDiff(current.expected, baseline.actual),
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
        title: 'RESULTS',
        indexColumn: 0,
        displayConfig,
    });
});

/**
 * Show added and removed results with `-` where the other side is missing.
 * `Δ measure` is `to - from`, colored by the evaluation's valence. It stays empty
 * when either side is missing or has no measure. Added rows show the `to` label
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
    const evaluations = makeEvaluationLookup(suite.evaluations);
    const labels = [
        '#/∑',
        'change',
        'evaluation',
        'input',
        'from label',
        'from measure',
        'from expected',
        'from actual',
        'to label',
        'to measure',
        'Δ measure',
        'to expected',
        'to actual',
    ];
    const rows = comparisons.pipe(
        Stream.mapEffect(
            Effect.fnUntraced(function* (comparison) {
                const fromResult =
                    comparison._tag === 'OnlyTo'
                        ? undefined
                        : yield* codec.encode(comparison.from);
                const toResult =
                    comparison._tag === 'OnlyFrom'
                        ? undefined
                        : yield* codec.encode(comparison.to);
                const evaluation =
                    comparison._tag === 'OnlyFrom'
                        ? comparison.from.evaluation
                        : comparison.to.evaluation;
                const unit = evaluations.unit(evaluation);
                const showSide = (
                    side: typeof fromResult,
                    isNew: boolean,
                ): [string, string, string, string] =>
                    side === undefined
                        ? ['-', '-', '-', '-']
                        : [
                              showLabel(
                                  cfg,
                                  side.label,
                                  evaluations.label(evaluation, side.label),
                                  isNew,
                              ),
                              showMeasure(side, unit),
                              JSON.stringify(side.expected, null, 2),
                              JSON.stringify(side.actual, null, 2),
                          ];
                const [fromLabel, fromMeasure, fromExpected, fromActual] =
                    showSide(fromResult, false);
                const [toLabel, toMeasure, toExpected, toActual] = showSide(
                    toResult,
                    comparison._tag === 'OnlyTo',
                );
                const delta =
                    fromResult?.measure === undefined ||
                    toResult?.measure === undefined
                        ? ''
                        : colorChange(
                              cfg,
                              toResult.measure - fromResult.measure,
                              evaluations.measure(evaluation),
                              withUnit(
                                  formatNumber(
                                      toResult.measure - fromResult.measure,
                                  ),
                                  unit,
                              ),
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
                    JSON.stringify((toResult ?? fromResult)?.input, null, 2),
                    fromLabel,
                    fromMeasure,
                    fromExpected,
                    fromActual,
                    toLabel,
                    toMeasure,
                    delta,
                    toExpected,
                    toActual,
                ];
                return fields.map((value, index): [string, string[]] => [
                    labels[index],
                    value.split('\n'),
                ]);
            }),
        ),
    );
    const identity = (run: TestRun) =>
        `${run.suite} / ${run.variant} / ${run.store === 'snapshot' ? `run:${run.id}` : 'cached run'}`;
    const fromIdentity = Option.match(from, {
        onNone: () => 'no baseline',
        onSome: identity,
    });
    const table = yield* prepareTable(rows, {
        columns: labels.map(label => ({label})),
        title: 'RESULTS',
        indexColumn: 0,
        displayConfig,
    });
    return {
        ...table,
        chunks: Stream.make(
            `from: ${fromIdentity}\nto: ${identity(to)}\n`,
        ).pipe(Stream.concat(table.chunks)),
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
        prefix: 'tons-of-tests-results-',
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
