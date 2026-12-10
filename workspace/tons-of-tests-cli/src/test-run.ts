import * as PT from '@creative-introvert/tons-of-tests';
import {Effect, Option, Stream} from 'effect';

import type {AppConfigShape} from './Config.js';
import {
    InvalidCommandOptions,
    matchesFilters,
    selectStats,
    type ResultFilters,
    type RunReference,
} from './common.js';

/** The parts of a suite that reading runs and computing their stats need. */
export type ReadableSuite<I> = PT.TestRepository.TestResultSchemas<
    I,
    PT.Test.EvaluationsBound
> & {readonly name: string};

export const selectVariants = Effect.fn('TestRun.variants')(function* <
    I,
    O,
    T,
    V extends PT.Test.EvaluationsBound,
    S,
>(suite: AppConfigShape<I, O, T, V, S>['testSuite'], variant?: string) {
    const names =
        variant !== undefined
            ? [variant]
            : suite.variants === undefined
              ? ['default']
              : Object.keys(suite.variants);
    if (names.length === 0) {
        return yield* new InvalidCommandOptions({
            message: `${suite.name} defines no variants. Add one to run tests.`,
        });
    }
    return yield* Effect.forEach(names, name =>
        PT.Test.selectVariant(suite, name).pipe(
            Effect.map(selected => selected.name),
        ),
    );
});

/** Resolves a reference to a complete run of `suite`. */
export const resolveRun = Effect.fn('TestRun.resolve')(function* (
    suite: string,
    reference: RunReference,
) {
    const repository = yield* PT.TestRepository.TestRepository;
    const selected =
        reference._tag === 'Run'
            ? yield* repository.getTestRun({
                  store: 'snapshot',
                  id: reference.id,
              })
            : yield* repository.getBaselineTestRun({
                  suite,
                  variant: reference.variant,
              });
    if (Option.isNone(selected)) {
        return yield* reference._tag === 'Run'
            ? new PT.Error.TestRunNotFound({
                  runId: reference.id,
                  store: 'snapshot',
              })
            : new PT.Error.TestBaselineNotFound({
                  suite,
                  variant: reference.variant,
              });
    }
    // Runs of other suites have other evaluations.
    if (selected.value.suite !== suite) {
        return yield* new InvalidCommandOptions({
            message: `run:${selected.value.id} belongs to suite ${selected.value.suite}, not ${suite}.`,
        });
    }
    if (selected.value.state !== 'Complete') {
        return yield* new PT.Error.TestRunIncomplete({
            suite: selected.value.suite,
            runId: selected.value.id,
            variant: selected.value.variant,
            state: selected.value.state,
        });
    }
    return selected.value;
});

/**
 * Finish and cache one variant before reporting. With `cached`, reuse only its
 * latest cached run if complete, including an empty run. A missing, running,
 * or failed cached run reruns; no baseline or older success is used as a fallback.
 * Report filters never change cached results.
 */
export const executeRun = Effect.fn('TestRun.execute')(function* <
    I,
    O,
    T,
    V extends PT.Test.EvaluationsBound,
    S,
>({
    config,
    cached,
    variant,
}: {
    config: AppConfigShape<I, O, T, V, S>;
    cached: boolean;
    variant?: string | undefined;
}) {
    const selected = yield* PT.Test.selectVariant(config.testSuite, variant);
    const repository = yield* PT.TestRepository.TestRepository;
    const identity = {suite: config.testSuite.name, variant: selected.name};
    const latest = cached
        ? yield* repository.getLatestTestRun(identity)
        : Option.none();
    const reused = Option.isSome(latest) && latest.value.state === 'Complete';
    const run =
        reused && Option.isSome(latest)
            ? latest.value
            : (yield* repository.withTestRun(identity, run =>
                  PT.Test.execute<I, O, T, V, S>(config.testSuite, {
                      variant: selected.name,
                      concurrency: config.concurrency,
                  }).pipe(
                      Stream.grouped(50),
                      Stream.runForEach(results =>
                          repository.insertTestResults(
                              results,
                              run,
                              config.testSuite,
                          ),
                      ),
                  ),
              )).run;
    return {
        run,
        reused,
        source: reused ? ('cache' as const) : ('fresh' as const),
    };
});

/**
 * Reads the comparison stream once and aggregates every `to` result that passes
 * the aggregate filters. Then applies the row filters: `summarize` skips removed
 * rows without reading them, `diff` hides unchanged rows. So aggregates include
 * unchanged results. In diff mode, the `from` aggregates come from a separate
 * read of `from` in saved order, so they match `stats` for that run.
 */
const prepareRunReport = Effect.fn('TestRun.savedReport')(function* <I>({
    suite,
    displayConfig,
    from,
    to,
    mode,
    groupBy,
    ...filters
}: ResultFilters & {
    suite: ReadableSuite<I>;
    displayConfig: Partial<PT.DisplayConfig.DisplayConfig> | undefined;
    from: Option.Option<PT.TestRepository.TestRun>;
    to: PT.TestRepository.TestRun;
    mode: 'summarize' | 'diff';
    groupBy?: PT.Test.GroupBy | undefined;
}) {
    const repository = yield* PT.TestRepository.TestRepository;
    const comparisons: Stream.Stream<
        PT.Test.TestResultComparison<PT.Test.TestResult<I>>,
        PT.Error.RepositoryError,
        PT.TestRepository.TestRepository
    > = Option.isSome(from)
        ? PT.Test.compareRuns({
              from: from.value,
              to,
              suite,
              includeOnlyFrom: mode === 'diff',
          })
        : repository
              .getTestResultsStream(to, suite)
              .pipe(Stream.map(to => ({_tag: 'OnlyTo' as const, to})));
    const toStats = yield* PT.Test.makeRunStats(suite, {groupBy});
    const aggregateFilters = {...filters, labels: Option.none()};
    const rows = comparisons.pipe(
        Stream.tap(row =>
            Effect.sync(() => {
                if (
                    row._tag !== 'OnlyFrom' &&
                    matchesFilters(row.to, aggregateFilters)
                )
                    toStats.add(row.to);
            }),
        ),
        Stream.filter(row => {
            if (mode === 'diff' && row._tag === 'Matched' && !row.changed)
                return false;
            return matchesFilters(
                row._tag === 'OnlyFrom' ? row.from : row.to,
                filters,
            );
        }),
    );
    // `toStats` is complete only because both renderers read every row before they return.
    const report =
        mode === 'diff'
            ? yield* PT.Show.prepareComparison(rows, {
                  from,
                  to,
                  suite,
                  displayConfig,
              })
            : yield* PT.Show.prepareResults(
                  rows.pipe(
                      Stream.filter(row => row._tag !== 'OnlyFrom'),
                      Stream.map(row => ({
                          result: row.to,
                          baselineResult:
                              row._tag === 'Matched'
                                  ? Option.some(row.from)
                                  : Option.none(),
                      })),
                  ),
                  {
                      suite,
                      displayConfig,
                      hasBaseline: Option.isSome(from),
                  },
              );
    const fromStats =
        mode === 'diff' && Option.isSome(from)
            ? Option.some(
                  selectStats(
                      yield* PT.Test.computeRunStats({
                          run: from.value,
                          suite,
                          predicate: result =>
                              matchesFilters(result, aggregateFilters),
                          groupBy,
                      }),
                      filters.evaluations,
                  ),
              )
            : Option.none<ReadonlyArray<PT.Test.EvaluationStats>>();
    return {
        ...report,
        run: to,
        toStats: selectStats(toStats.finish(), filters.evaluations),
        fromStats,
    };
});

/** Compare the supplied complete runs without executing programs or changing baselines. */
export const prepareSavedReport = Effect.fn('TestRun.comparison')(function* <
    I,
    O,
    T,
    V extends PT.Test.EvaluationsBound,
    S,
>({
    config,
    from,
    to,
    groupBy,
    ...filters
}: ResultFilters & {
    config: AppConfigShape<I, O, T, V, S>;
    from: PT.TestRepository.TestRun;
    to: PT.TestRepository.TestRun;
    groupBy?: PT.Test.GroupBy | undefined;
}) {
    return yield* prepareRunReport<I>({
        ...filters,
        groupBy,
        suite: config.testSuite,
        displayConfig: config.displayConfig,
        from: Option.some(from),
        to,
        mode: 'diff',
    });
});

/**
 * Cache the full run before reading report rows. If reporting fails, the complete
 * cached run remains available for `--cached` or `commit`.
 */
export const prepareReport = Effect.fn('TestRun.report')(function* <
    I,
    O,
    T,
    V extends PT.Test.EvaluationsBound,
    S,
>({
    config,
    cached,
    variant,
    mode,
    groupBy,
    ...filters
}: ResultFilters & {
    config: AppConfigShape<I, O, T, V, S>;
    cached: boolean;
    variant?: string | undefined;
    mode: 'summarize' | 'diff';
    groupBy?: PT.Test.GroupBy | undefined;
}) {
    const selected = yield* executeRun<I, O, T, V, S>({
        config,
        cached,
        variant,
    });
    const repository = yield* PT.TestRepository.TestRepository;
    const baseline = yield* repository.getBaselineTestRun(selected.run);
    const report = yield* prepareRunReport<I>({
        ...filters,
        suite: config.testSuite,
        displayConfig: config.displayConfig,
        from: baseline,
        to: selected.run,
        mode,
        groupBy,
    });
    return {...report, reused: selected.reused, source: selected.source};
});
