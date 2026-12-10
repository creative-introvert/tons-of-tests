import * as PT from '@creative-introvert/tons-of-tests';
import {Command} from 'effect/cli';
import {Console, Effect, Option, Stdio, Stream} from 'effect';

import {type AppConfigShape} from './Config.js';
import {
    cached,
    groupBy,
    requireEvaluations,
    resultFilterFlags,
    variant,
} from './common.js';
import {prepareReport, selectVariants} from './test-run.js';

export const summarize = <
    I,
    O,
    T,
    V extends PT.Test.EvaluationsBound,
    S = never,
>(
    config: AppConfigShape<I, O, T, V, S>,
) =>
    Command.make(
        'summarize',
        {cached, variant, groupBy, ...resultFilterFlags},
        ({groupBy, ...options}) =>
            Effect.gen(function* () {
                yield* requireEvaluations(
                    config.testSuite,
                    options.evaluations,
                );
                const variants = yield* selectVariants<I, O, T, V, S>(
                    config.testSuite,
                    Option.getOrUndefined(options.variant),
                );
                for (const variant of variants) {
                    yield* Effect.gen(function* () {
                        const report = yield* prepareReport<I, O, T, V, S>({
                            ...options,
                            variant,
                            groupBy: Option.getOrUndefined(groupBy),
                            config,
                            mode: 'summarize',
                        });
                        yield* Console.log(
                            `${report.run.suite} / ${variant} (${report.source})`,
                        );
                        if (report.count === 0) {
                            yield* Console.log('NO TEST RESULTS VISIBLE');
                        } else {
                            const stdio = yield* Stdio.Stdio;
                            yield* report.chunks.pipe(
                                Stream.run(stdio.stdout()),
                            );
                        }
                        yield* Console.log(
                            `\n${PT.Show.stats({stats: report.toStats, displayConfig: config.displayConfig})}`,
                        );
                    }).pipe(Effect.scoped);
                }
            }),
    ).pipe(
        Command.withDescription(
            'Run all configured variants in declaration order, summarize their filtered results, and show each evaluation’s aggregates. Use --variant to select one, --cached to reuse results, and commit to save snapshots. Filters affect display only.',
        ),
    );
