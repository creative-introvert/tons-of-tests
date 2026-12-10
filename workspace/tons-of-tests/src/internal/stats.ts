import colors from 'ansi-colors';
import {Option} from 'effect';

import type {DisplayConfig} from '../DisplayConfig.js';
import type {RunStats} from '../Show.js';
import type {EvaluationStats} from '../Test.js';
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
const aggregateNames = (stats: ReadonlyArray<EvaluationStats>): string[] => [
    ...new Set(
        stats.flatMap(evaluation =>
            evaluation.aggregates.map(aggregate => aggregate.name),
        ),
    ),
];

/** Empty when the evaluation has no aggregate of that name, `-` for `None`. */
const aggregateCells = (
    names: ReadonlyArray<string>,
    stats: EvaluationStats,
): string[] =>
    names.map(name => {
        const aggregate = stats.aggregates.find(
            aggregate => aggregate.name === name,
        );
        return aggregate === undefined
            ? ''
            : Option.match(aggregate.value, {
                  onNone: () => '-',
                  onSome: aggregate.format,
              });
    });

/**
 * One row per evaluation or aggregate with a description, in declared order:
 * each evaluation, then its aggregates. Empty when nothing has a description.
 * Each evaluation and aggregate appears once, even when `stats` spans runs.
 */
const showLegend = (
    displayConfig: Partial<DisplayConfig> | undefined,
    stats: ReadonlyArray<EvaluationStats>,
): string => {
    const rows = new Map<string, string[]>();
    for (const {evaluation, description, aggregates} of stats) {
        if (description !== undefined)
            rows.set(JSON.stringify([evaluation]), [
                evaluation,
                '',
                description,
            ]);
        for (const aggregate of aggregates)
            if (aggregate.description !== undefined)
                rows.set(JSON.stringify([evaluation, aggregate.name]), [
                    evaluation,
                    aggregate.name,
                    aggregate.description,
                ]);
    }
    return rows.size === 0
        ? ''
        : showTable(
              displayConfig,
              'LEGEND',
              ['evaluation', 'aggregate', 'description'],
              [...rows.values()],
          );
};

/**
 * One row per evaluation of one run. A LEGEND table follows when an evaluation
 * or aggregate has a description.
 */
export const showStats = ({
    stats,
    displayConfig,
}: {
    stats: ReadonlyArray<EvaluationStats>;
    displayConfig?: Partial<DisplayConfig> | undefined;
}): string => {
    const names = aggregateNames(stats);
    return (
        showTable(
            displayConfig,
            'STATS',
            ['evaluation', 'cases', ...names],
            stats.map(evaluation => [
                evaluation.evaluation,
                String(evaluation.cases),
                ...aggregateCells(names, evaluation),
            ]),
        ) + showLegend(displayConfig, stats)
    );
};

/**
 * One row per evaluation per run. A variant without a baseline gets one row of `-`.
 * A LEGEND table follows when an evaluation or aggregate has a description.
 */
export const showRunStats = ({
    stats: runs,
    displayConfig,
}: {
    stats: ReadonlyArray<RunStats>;
    displayConfig?: Partial<DisplayConfig> | undefined;
}): string => {
    const evaluations = runs.flatMap(({stats}) =>
        Option.isSome(stats) ? stats.value.evaluations : [],
    );
    const names = aggregateNames(evaluations);
    const table = showTable(
        displayConfig,
        'STATS',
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
        runs.flatMap(({suite, variant, source, removed, stats}) => {
            const status = [
                ...(removed ? ['removed'] : []),
                ...(Option.isNone(stats) ? ['no baseline'] : []),
            ].join(', ');
            if (Option.isNone(stats)) {
                return [
                    [
                        suite,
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
            const {run, evaluations} = stats.value;
            return evaluations.map(evaluation => [
                suite,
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
    return table + showLegend(displayConfig, evaluations);
};

/**
 * One row per aggregate of each evaluation in `to`. `Δ` is `to - from`,
 * colored by the aggregate's valence. A missing side shows `-`, and so does `Δ`.
 * A LEGEND table for `to` follows when an evaluation or aggregate has a description.
 */
export const showDiffStats = ({
    from,
    to,
    displayConfig,
}: {
    from: Option.Option<ReadonlyArray<EvaluationStats>>;
    to: ReadonlyArray<EvaluationStats>;
    displayConfig?: Partial<DisplayConfig> | undefined;
}): string => {
    const cfg = {...makeDefault(), ...displayConfig};
    const table = showTable(
        displayConfig,
        'STATS',
        ['evaluation', 'aggregate', 'from', 'to', 'Δ'],
        to.flatMap(toStats => {
            const fromStats = Option.flatMap(from, stats =>
                Option.fromNullishOr(
                    stats.find(
                        ({evaluation}) => evaluation === toStats.evaluation,
                    ),
                ),
            );
            return toStats.aggregates.map(aggregate => {
                const fromValue = Option.flatMap(fromStats, ({aggregates}) =>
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
                    fromValue,
                    (a, b) => a - b,
                );
                return [
                    toStats.evaluation,
                    aggregate.name,
                    show(fromValue),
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
    return table + showLegend(displayConfig, to);
};
