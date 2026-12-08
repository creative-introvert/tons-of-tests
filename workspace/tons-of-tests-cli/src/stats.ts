import * as PT from '@creative-introvert/tons-of-tests';
import {Command, Flag} from 'effect/cli';
import {
    Effect,
    Option,
    Schema,
    SchemaTransformation,
    Stdio,
    Stream,
} from 'effect';

import type {AppConfigShape} from './Config.js';
import {
    aggregateFilterFlags,
    InvalidCommandOptions,
    matchesFilters,
    requireEvaluations,
    RunReference,
    selectSummaries,
    variant,
    type ResultFilters,
} from './common.js';
import {
    executeRun,
    explainRemovedEvaluation,
    resolveRun,
    selectVariants,
    type ReadableSuite,
} from './test-run.js';

const RunReferences = Schema.String.pipe(
    Schema.decodeTo(
        Schema.Array(RunReference).check(Schema.isNonEmpty()),
        SchemaTransformation.transform({
            decode: (value): readonly string[] => value.split(','),
            encode: values => values.join(','),
        }),
    ),
);

export const summarizeRuns = Effect.fn('Stats.runs')(function* <
    I,
    O,
    T,
    V extends PT.Test.EvaluationsBound,
    S,
>({
    config,
    references,
    cached = false,
    variant,
    ...filters
}: ResultFilters & {
    config: AppConfigShape<I, O, T, V, S>;
    references?: readonly RunReference[] | undefined;
    cached?: boolean | undefined;
    variant?: string | undefined;
}) {
    const {testSuite} = config;
    const suite: ReadableSuite<I> = testSuite;
    const configured =
        testSuite.variants === undefined
            ? ['default']
            : Object.keys(testSuite.variants);
    const summarize = (
        run: PT.TestRepository.TestRun,
        source: PT.Show.RunSummary['source'],
    ) =>
        PT.Test.summarizeRun({
            run,
            suite,
            predicate: result => matchesFilters(result, filters),
        }).pipe(
            Effect.map((summaries): PT.Show.RunSummary => ({
                name: run.name,
                variant: run.variant,
                source,
                retired: !configured.includes(run.variant),
                summary: Option.some({
                    run,
                    evaluations: selectSummaries(
                        summaries,
                        filters.evaluations,
                    ),
                }),
            })),
        );
    if (references !== undefined) {
        return yield* Effect.forEach(
            references,
            reference =>
                Effect.flatMap(resolveRun(testSuite.name, reference), run =>
                    summarize(run, 'snapshot'),
                ),
            {concurrency: 1},
        );
    }
    const variants = yield* selectVariants<I, O, T, V, S>(testSuite, variant);
    return yield* Effect.forEach(
        variants,
        variant =>
            Effect.gen(function* () {
                const selected = yield* executeRun<I, O, T, V, S>({
                    config,
                    cached,
                    variant,
                });
                return yield* explainRemovedEvaluation(
                    summarize(selected.run, selected.source),
                    selected.run,
                );
            }),
        {concurrency: 1},
    );
});

export const stats = <I, O, T, V extends PT.Test.EvaluationsBound, S = never>(
    config: AppConfigShape<I, O, T, V, S>,
) =>
    Command.make(
        'stats',
        {
            variant,
            cached: Flag.Boolean('cached').pipe(
                Flag.optional,
                Flag.withDescription(
                    'Reuse each variant’s latest cached attempt if complete, even after code changes. Rerun missing, running, or failed attempts.',
                ),
            ),
            runs: Flag.String('runs').pipe(
                Flag.withSchema(RunReferences),
                Flag.optional,
                Flag.withDescription(
                    'Read saved variant baselines or run:<id> snapshots of this suite in display order, separated by commas. Runs no programs; cannot be combined with --variant or --cached.',
                ),
            ),
            ...aggregateFilterFlags,
        },
        ({runs, variant, cached, ...filters}) =>
            Effect.gen(function* () {
                yield* requireEvaluations(
                    config.testSuite,
                    filters.evaluations,
                );
                if (
                    Option.isSome(runs) &&
                    (Option.isSome(variant) || Option.isSome(cached))
                ) {
                    return yield* new InvalidCommandOptions({
                        message:
                            '--runs cannot be combined with --variant or --cached.',
                    });
                }
                const summaries = yield* summarizeRuns<I, O, T, V, S>({
                    config,
                    references: Option.getOrUndefined(runs),
                    variant: Option.getOrUndefined(variant),
                    cached: Option.getOrElse(cached, () => false),
                    ...filters,
                });
                const stdio = yield* Stdio.Stdio;
                yield* Stream.succeed(
                    `${PT.Show.runSummaries({summaries, displayConfig: config.displayConfig})}\n`,
                ).pipe(Stream.run(stdio.stdout()));
            }),
    ).pipe(
        Command.withDescription(
            'Run all configured variants and show one row per evaluation per variant, with each evaluation’s aggregates over all filtered results. Use --cached to reuse results, or --runs to read committed snapshots without running programs.',
        ),
    );
