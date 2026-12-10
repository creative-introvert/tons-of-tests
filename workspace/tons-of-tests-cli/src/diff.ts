import * as PT from '@creative-introvert/tons-of-tests';
import {Command, Flag} from 'effect/cli';
import {Console, Effect, Option, Schema, Stdio, Stream} from 'effect';

import {type AppConfigShape} from './Config.js';
import {
    groupBy,
    InvalidCommandOptions,
    requireEvaluations,
    resultFilterFlags,
    RunReference,
    variant,
} from './common.js';
import {
    prepareReport,
    prepareSavedReport,
    resolveRun,
    selectVariants,
} from './test-run.js';

/**
 * Raised when `diff --exit-on-diff` finds visible changed, added, or removed rows.
 * All selected variants are shown before this failure is returned.
 * Execution and report errors still stop the command immediately.
 * `CLI.run` sets exit code 1; `CLI.effect` exposes this typed failure.
 */
export class DiffNonEmpty extends Schema.TaggedError<
    DiffNonEmpty,
    {readonly brand: unique symbol}
>()('DiffNonEmpty', {count: Schema.Int}) {
    override get message() {
        return `diff found ${this.count} changed, added, or removed ${this.count === 1 ? 'result' : 'results'}.`;
    }
}

const exitOnDiff = Flag.Boolean('exit-on-diff').pipe(
    Flag.withDefault(false),
    Flag.withDescription(
        'Show all selected variants, then exit with code 1 if any filtered view contains differences.',
    ),
);

const renderDiff = Effect.fn('Diff.render')(function* (
    report: Effect.Success<ReturnType<typeof prepareSavedReport>>,
    displayConfig: Partial<PT.DisplayConfig.DisplayConfig> | undefined,
) {
    if (Option.isNone(report.fromStats)) {
        yield* Console.log(
            'No committed baseline. Selected results are shown as added.',
        );
    }
    const stdio = yield* Stdio.Stdio;
    yield* report.chunks.pipe(Stream.run(stdio.stdout()));
    if (report.count === 0) yield* Console.log('NO TEST RESULTS VISIBLE');
    yield* Console.log(
        [
            '',
            'Aggregates over all filtered results, including unchanged ones:',
            PT.Show.diffStats({
                from: report.fromStats,
                to: report.toStats,
                displayConfig,
            }),
        ].join('\n'),
    );
    return report.count;
});

export const diff = <I, O, T, V extends PT.Test.EvaluationsBound, S = never>(
    config: AppConfigShape<I, O, T, V, S>,
) =>
    Command.make(
        'diff',
        {
            exitOnDiff,
            cached: Flag.Boolean('cached').pipe(
                Flag.optional,
                Flag.withDescription(
                    'Reuse each variant’s latest cached run if complete, even after code changes. Rerun missing, running, or failed cached runs.',
                ),
            ),
            variant,
            from: Flag.String('from').pipe(
                Flag.withSchema(RunReference),
                Flag.optional,
                Flag.withDescription(
                    'Use a saved variant baseline or run:<id> snapshot as the from side. Requires --to; cannot be combined with --variant or --cached.',
                ),
            ),
            to: Flag.String('to').pipe(
                Flag.withSchema(RunReference),
                Flag.optional,
                Flag.withDescription(
                    'Use a saved variant baseline or run:<id> snapshot as the to side. Requires --from; cannot be combined with --variant or --cached.',
                ),
            ),
            groupBy,
            ...resultFilterFlags,
        },
        ({exitOnDiff, cached, variant, from, to, groupBy, ...filters}) =>
            Effect.gen(function* () {
                yield* requireEvaluations(
                    config.testSuite,
                    filters.evaluations,
                );
                const explicit = Option.isSome(from) || Option.isSome(to);
                if (explicit && (Option.isNone(from) || Option.isNone(to))) {
                    return yield* new InvalidCommandOptions({
                        message: 'Pass both --from and --to, or neither.',
                    });
                }
                if (
                    explicit &&
                    (Option.isSome(variant) || Option.isSome(cached))
                ) {
                    return yield* new InvalidCommandOptions({
                        message:
                            '--from and --to cannot be combined with --variant or --cached.',
                    });
                }
                let count = 0;
                if (Option.isSome(from) && Option.isSome(to)) {
                    const report = yield* prepareSavedReport<I, O, T, V, S>({
                        config,
                        from: yield* resolveRun(
                            config.testSuite.name,
                            from.value,
                        ),
                        to: yield* resolveRun(config.testSuite.name, to.value),
                        groupBy: Option.getOrUndefined(groupBy),
                        ...filters,
                    });
                    yield* Console.log('Snapshots');
                    count = yield* renderDiff(report, config.displayConfig);
                } else {
                    const variants = yield* selectVariants<I, O, T, V, S>(
                        config.testSuite,
                        Option.getOrUndefined(variant),
                    );
                    for (const selected of variants) {
                        count += yield* Effect.gen(function* () {
                            const report = yield* prepareReport<I, O, T, V, S>({
                                config,
                                cached: Option.getOrElse(cached, () => false),
                                variant: selected,
                                mode: 'diff',
                                groupBy: Option.getOrUndefined(groupBy),
                                ...filters,
                            });
                            yield* Console.log(
                                `${report.run.suite} / ${selected} (${report.source})`,
                            );
                            return yield* renderDiff(
                                report,
                                config.displayConfig,
                            );
                        }).pipe(Effect.scoped);
                    }
                }
                if (exitOnDiff && count > 0)
                    return yield* new DiffNonEmpty({count});
            }).pipe(Effect.scoped),
    ).pipe(
        Command.withDescription(
            'Run all configured variants and compare each with its committed baseline. Without a baseline, show results as added. Use --cached to reuse results, or --from and --to to compare snapshots of this suite without running programs. Shows each evaluation’s aggregates on the from and to sides, over all filtered results, including unchanged ones.',
        ),
    );
