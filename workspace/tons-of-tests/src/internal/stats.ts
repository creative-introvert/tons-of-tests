import colors from 'ansi-colors';
import {Option} from 'effect';

import type {DisplayConfig} from '../DisplayConfig.js';
import type {RunStats} from '../Show.js';
import type {EvaluationStats, ResultGroup} from '../Test.js';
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

/** Parentheses mark groups that are not a tag. A tag set uses the `--all-tags` syntax. */
const showGroup = (group: ResultGroup): string => {
    switch (group._tag) {
        case 'All':
            return '(all)';
        case 'Untagged':
            return '(untagged)';
        case 'Tag':
            return group.tag;
        case 'TagSet':
            return group.tags.join(',');
    }
};

/** Whether the table needs a `group` column. */
const isGrouped = (stats: ReadonlyArray<EvaluationStats>): boolean =>
    stats.some(({group}) => group._tag !== 'All');

/**
 * One row per group per evaluation of one run, in list order. A `group` column
 * comes first when some stats cover a group other than `All`. A LEGEND table
 * follows when an evaluation or aggregate has a description.
 */
export const showStats = ({
    stats,
    displayConfig,
}: {
    stats: ReadonlyArray<EvaluationStats>;
    displayConfig?: Partial<DisplayConfig> | undefined;
}): string => {
    const names = aggregateNames(stats);
    const grouped = isGrouped(stats);
    return (
        showTable(
            displayConfig,
            'STATS',
            [...(grouped ? ['group'] : []), 'evaluation', 'cases', ...names],
            stats.map(evaluation => [
                ...(grouped ? [showGroup(evaluation.group)] : []),
                evaluation.evaluation,
                String(evaluation.cases),
                ...aggregateCells(names, evaluation),
            ]),
        ) + showLegend(displayConfig, stats)
    );
};

/**
 * One row per group per evaluation per run. A variant without a baseline gets
 * one row of `-`. A `group` column follows `status` when some stats cover a
 * group other than `All`. A LEGEND table follows when an evaluation or
 * aggregate has a description.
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
    const grouped = isGrouped(evaluations);
    const table = showTable(
        displayConfig,
        'STATS',
        [
            'suite',
            'variant',
            'run',
            'source',
            'status',
            ...(grouped ? ['group'] : []),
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
                        ...(grouped ? ['-'] : []),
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
                ...(grouped ? [showGroup(evaluation.group)] : []),
                evaluation.evaluation,
                String(evaluation.cases),
                ...aggregateCells(names, evaluation),
            ]);
        }),
    );
    return table + showLegend(displayConfig, evaluations);
};

/**
 * One row per aggregate of each group and evaluation in `to`, matched with the
 * same group and evaluation in `from`. Rows of groups found only in `from`
 * come last, in `from` order, with `to` shown as `-`. `Δ` is `to - from`,
 * colored by the aggregate's valence. A missing side shows `-`, and so does `Δ`.
 * A `group` column comes first when some stats cover a group other than `All`.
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
    const fromStats = Option.getOrElse(from, () => []);
    const grouped = isGrouped(to) || isGrouped(fromStats);
    const key = ({group, evaluation}: EvaluationStats) =>
        JSON.stringify([group, evaluation]);
    const fromByKey = new Map(fromStats.map(stats => [key(stats), stats]));
    const toKeys = new Set(to.map(key));
    const show = (format: (value: number) => string) =>
        Option.match({onNone: () => '-', onSome: format});
    const prefix = ({group, evaluation}: EvaluationStats) => [
        ...(grouped ? [showGroup(group)] : []),
        evaluation,
    ];
    const table = showTable(
        displayConfig,
        'STATS',
        [
            ...(grouped ? ['group'] : []),
            'evaluation',
            'aggregate',
            'from',
            'to',
            'Δ',
        ],
        [
            ...to.flatMap(toStats => {
                const matched = fromByKey.get(key(toStats));
                return toStats.aggregates.map(aggregate => {
                    const fromValue = Option.flatMap(
                        Option.fromNullishOr(
                            matched?.aggregates.find(
                                ({name}) => name === aggregate.name,
                            ),
                        ),
                        ({value}) => value,
                    );
                    const delta = Option.zipWith(
                        aggregate.value,
                        fromValue,
                        (a, b) => a - b,
                    );
                    return [
                        ...prefix(toStats),
                        aggregate.name,
                        show(aggregate.format)(fromValue),
                        show(aggregate.format)(aggregate.value),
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
            ...fromStats
                .filter(stats => !toKeys.has(key(stats)))
                .flatMap(stats =>
                    stats.aggregates.map(aggregate => [
                        ...prefix(stats),
                        aggregate.name,
                        show(aggregate.format)(aggregate.value),
                        '-',
                        '-',
                    ]),
                ),
        ],
    );
    return table + showLegend(displayConfig, to);
};
