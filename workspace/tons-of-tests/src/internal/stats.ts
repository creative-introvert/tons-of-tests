import colors from 'ansi-colors';
import {Option} from 'effect';

import type {DisplayConfig} from '../DisplayConfig.js';
import type {RunSummary} from '../Show.js';
import type {EvaluationSummary} from '../Test.js';
import {
    colorChange,
    showBorder,
    showHeader,
    showRow,
    showTitle,
} from './common.js';
import {makeDefault} from './DisplayConfig.js';

const showTable = (
    displayConfig: Partial<DisplayConfig> | undefined,
    title: string,
    labels: ReadonlyArray<string>,
    rows: ReadonlyArray<ReadonlyArray<string>>,
): string => {
    const cfg = {...makeDefault(), ...displayConfig};
    const widths = labels.map((label, index) =>
        rows.reduce(
            (width, row) => Math.max(width, colors.unstyle(row[index]).length),
            label.length,
        ),
    );
    return (
        showTitle(cfg, widths, colors.bold(title)) +
        showHeader(
            cfg,
            widths,
            labels.map(label => ({label})),
        ) +
        showBorder(cfg, widths, 'middle') +
        rows
            .map(row =>
                showRow(
                    cfg,
                    row.map((value, index) => [labels[index], [value]]),
                    widths,
                    1,
                ),
            )
            .join('') +
        showBorder(cfg, widths, 'bottom')
    );
};

/**
 * Aggregate names by first appearance: evaluations in declared order, and each
 * evaluation's aggregates in declared order.
 */
const aggregateNames = (
    summaries: ReadonlyArray<EvaluationSummary>,
): string[] => [
    ...new Set(
        summaries.flatMap(summary =>
            summary.aggregates.map(aggregate => aggregate.name),
        ),
    ),
];

/** Empty when the evaluation has no aggregate of that name, `-` for `None`. */
const aggregateCells = (
    names: ReadonlyArray<string>,
    summary: EvaluationSummary,
): string[] =>
    names.map(name => {
        const aggregate = summary.aggregates.find(
            aggregate => aggregate.name === name,
        );
        return aggregate === undefined
            ? ''
            : Option.match(aggregate.value, {
                  onNone: () => '-',
                  onSome: aggregate.format,
              });
    });

/** One row per evaluation of one run. */
export const showStats = ({
    summaries,
    displayConfig,
}: {
    summaries: ReadonlyArray<EvaluationSummary>;
    displayConfig?: Partial<DisplayConfig> | undefined;
}): string => {
    const names = aggregateNames(summaries);
    return showTable(
        displayConfig,
        'STATS',
        ['evaluation', 'cases', ...names],
        summaries.map(summary => [
            summary.evaluation,
            String(summary.cases),
            ...aggregateCells(names, summary),
        ]),
    );
};

/** One row per evaluation per run. A variant without a baseline gets one row of `-`. */
export const showRunSummaries = ({
    summaries,
    displayConfig,
}: {
    summaries: ReadonlyArray<RunSummary>;
    displayConfig?: Partial<DisplayConfig> | undefined;
}): string => {
    const names = aggregateNames(
        summaries.flatMap(({summary}) =>
            Option.isSome(summary) ? summary.value.evaluations : [],
        ),
    );
    return showTable(
        displayConfig,
        'RUN STATISTICS',
        [
            'suite',
            'variant',
            'run',
            'source',
            'status',
            'evaluation',
            'cases',
            ...names,
        ],
        summaries.flatMap(({name, variant, source, retired, summary}) => {
            const status = [
                ...(retired ? ['retired'] : []),
                ...(Option.isNone(summary) ? ['no baseline'] : []),
            ].join(', ');
            if (Option.isNone(summary)) {
                return [
                    [
                        name,
                        variant,
                        '-',
                        source,
                        status,
                        '-',
                        '-',
                        ...names.map(() => '-'),
                    ],
                ];
            }
            const {run, evaluations} = summary.value;
            return evaluations.map(evaluation => [
                name,
                variant,
                run.store === 'snapshot' ? `run:${run.id}` : '-',
                source,
                status,
                evaluation.evaluation,
                String(evaluation.cases),
                ...aggregateCells(names, evaluation),
            ]);
        }),
    );
};

/**
 * One row per aggregate of each evaluation in `after`. `Δ` is `after - before`,
 * colored by the aggregate's valence. A missing side shows `-`, and so does `Δ`.
 */
export const showDiffStats = ({
    before,
    after,
    displayConfig,
}: {
    before: Option.Option<ReadonlyArray<EvaluationSummary>>;
    after: ReadonlyArray<EvaluationSummary>;
    displayConfig?: Partial<DisplayConfig> | undefined;
}): string => {
    const cfg = {...makeDefault(), ...displayConfig};
    return showTable(
        displayConfig,
        'DIFF',
        ['evaluation', 'aggregate', 'before', 'after', 'Δ'],
        after.flatMap(summary => {
            const previous = Option.flatMap(before, summaries =>
                Option.fromNullishOr(
                    summaries.find(
                        ({evaluation}) => evaluation === summary.evaluation,
                    ),
                ),
            );
            return summary.aggregates.map(aggregate => {
                const beforeValue = Option.flatMap(previous, ({aggregates}) =>
                    Option.flatMap(
                        Option.fromNullishOr(
                            aggregates.find(
                                ({name}) => name === aggregate.name,
                            ),
                        ),
                        ({value}) => value,
                    ),
                );
                const show = Option.match({
                    onNone: () => '-',
                    onSome: aggregate.format,
                });
                const delta = Option.zipWith(
                    aggregate.value,
                    beforeValue,
                    (a, b) => a - b,
                );
                return [
                    summary.evaluation,
                    aggregate.name,
                    show(beforeValue),
                    show(aggregate.value),
                    Option.match(delta, {
                        onNone: () => '-',
                        onSome: delta =>
                            colorChange(
                                cfg,
                                delta,
                                aggregate.valence,
                                aggregate.format(delta),
                            ),
                    }),
                ];
            });
        }),
    );
};
