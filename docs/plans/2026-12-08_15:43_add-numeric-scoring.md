Before revising, follow skill: ts-plan and get user approval. Delete this plan after implementation.

# Plan: Add Numeric Scoring

## Goal

- Today a suite judges each result only by a label. Reports show run-wide label counts, precision, recall, and
  program timing.
- After this change, a suite declares named evaluations. Each evaluation returns one result per case. Each result has
  a label and an optional numeric score.
- Each evaluation also declares its aggregates. An aggregate is a value that reports compute over the evaluation's
  results, such as a median score or precision.
- Design: [Add Numeric Scoring](../designs/add-numeric-scoring.md)

## Prerequisites

- Run every command from the repository root as `direnv exec . just <recipe> [arguments]`.
- The installed Effect version is `4.1.5`. Use the APIs from the installed `.d.ts` files.

## Out Of Scope

- `README.md` and the migration guide. `AGENTS.md` allows changes to them only on request.
- Changesets. Only the user manages releases.
- Upgrading existing stores. Old snapshot files fail with `RepositoryFormatError`. Old cache files are discarded.

## Task 1: Add valence, label, aggregate, and score modules

Files: `workspace/tons-of-tests/src/Valence.ts`, `workspace/tons-of-tests/src/Label.ts`,
`workspace/tons-of-tests/src/Aggregate.ts`, `workspace/tons-of-tests/src/Score.ts`,
`workspace/tons-of-tests/src/Classify.ts`, `workspace/tons-of-tests/src/Test.ts`,
`workspace/tons-of-tests/src/internal/Classify.ts`, `workspace/tons-of-tests/src/internal/common.ts`,
`workspace/tons-of-tests/src/index.ts`, `workspace/tons-of-tests/src/Aggregate.spec.ts`,
`workspace/tons-of-tests/src/Score.spec.ts`, `workspace/tons-of-tests/src/Label.spec.ts`,
`workspace/tons-of-tests/src/internal/Classify.spec.ts`

- Export `Aggregate`, `Label`, `Score`, and `Valence` from `index.ts`.
- `Valence.ts` exports the type and three values. `sign(after - before) * valence` is positive when a change from
  `before` to `after` is better.

  ```ts
  export type Valence = -1 | 0 | 1;
  export const POSITIVE = 1;
  export const NEUTRAL = 0;
  export const NEGATIVE = -1;
  ```

- Move `LabelSchema` and `Label`, with their doc comment, from `Classify.ts` to `Label.ts`. `Label.ts` becomes the
  module of the `Label` type.
- Replace `EvaluationResult` in `Test.ts` with the shape aggregates read. Task 2 builds the rest of the suite types
  around it.

  ```ts
  export type EvaluationResult<A, B> = {
      readonly result: A;
      readonly expected: B;
      /** Built-in or custom name following `Label.LabelSchema` rules. */
      readonly label: Label;
      /** Must be finite. Does not go through the evaluation's schemas. `undefined` means no score. */
      readonly score?: number | undefined;
  };
  ```

- Add `Aggregate.ts`. An aggregate is a fold: `initial` creates a state, `step` updates it with each result, and
  `finish` turns the final state into the reported value. `start` hides the state type. Each `start` call keeps its
  own state in a closure. Reports call `start` once for each evaluation in each run.

  ```ts
  export type Aggregate<A = unknown, B = unknown> = {
      /** Column header. Unique within its evaluation. */
      readonly name: string;
      /** Without one, the aggregate uses its evaluation's valence. */
      readonly valence?: Valence;
      /** Set by `Label.count` and `Label.share`. Gives this label its valence in result rows. */
      readonly label?: Label;
      readonly format: (value: number) => string;
      /** Starts one fold, for one evaluation in one run. */
      readonly start: () => {
          readonly step: (result: EvaluationResult<A, B>) => void;
          readonly finish: () => Option.Option<number>;
      };
  };

  export declare const make: <S, A = unknown, B = unknown>(options: {
      readonly name: string;
      readonly valence?: Valence;
      /** Defaults to whole numbers as they are and other numbers with two decimals. */
      readonly format?: (value: number) => string;
      readonly initial: () => S;
      readonly step: (state: S, result: EvaluationResult<A, B>) => S;
      readonly finish: (state: S) => Option.Option<number>;
  }) => Aggregate<A, B>;
  ```

- Add `formatNumber` to `internal/common.ts`. It returns `Number.isInteger(n) ? String(n) : n.toFixed(2)`.
  `Aggregate.make` uses it as the default `format`. Task 5 uses it for `Δ score`.
- Add `Score.ts`. Score aggregates skip results without a score.

  | Function | Default name | Value | Valence | Format |
  | --- | --- | --- | --- | --- |
  | `median({name?}?)` | `median` | `percentile` at 50 | the evaluation's | default |
  | `mean({name?}?)` | `mean` | arithmetic mean | the evaluation's | default |
  | `min({name?}?)` | `min` | smallest score | the evaluation's | default |
  | `max({name?}?)` | `max` | largest score | the evaluation's | default |
  | `percentile({p, name?})` | `p<p>`, for example `p95` | see below | the evaluation's | default |
  | `count({name?}?)` | `scored` | number of results with a score | `NEUTRAL` | default |

  - Every score aggregate except `count` returns `Option.none()` when no result has a score. In that case, `count`
    returns `Option.some(0)`.
  - `percentile` sorts the scores and takes the zero-based rank `p / 100 * (n - 1)`. When the rank falls between two
    scores, it interpolates linearly between them. So the median of an even number of scores still averages the two
    middle values, as today.
  - `Score.percentile({p})` throws a `RangeError` as soon as it is called with a `p` that is not finite or lies
    outside 0–100. A wrong `p` is a bug in the suite definition.
  - `median` and `percentile` keep every score of their evaluation. The others keep a fixed amount of state.
- Add `count` and `share` to `Label.ts`.
  - `count({label, valence?, name?})` counts results with that label. It always returns `Option.some`. Its default
    name is `count:<label>`.
  - `share({label, valence?, name?})` divides that count by the number of results of the evaluation. It returns
    `Option.none()` when the evaluation has no results. Its default name is `share:<label>`. It formats values with
    two decimals.
  - Both set `label`. Both always set `valence`: the given valence, else `POSITIVE` for `TP` and `TN`, `NEGATIVE`
    for `FP` and `FN`, and `NEUTRAL` for every other label.
  - Put this default valence lookup in `internal/Classify.ts`, next to the confusion labels (`TP`, `TN`, `FP`, `FN`).
    Task 5 uses it for labels that no aggregate counts.
- Add `precision({name?}?)` and `recall({name?}?)` to `Classify.ts`.
  - They read only `TP`, `FP`, and `FN`. Results with custom labels don't count.
  - Precision is `TP / (TP + FP)`. Recall is `TP / (TP + FN)`.
  - Both return `Option.none()` when the denominator is zero, because there is nothing to report. Today they return
    `0`.
  - Both have valence `POSITIVE` and format values with two decimals.
- Remove `Classify.Stats`. Remove these helpers from `internal/Classify.ts`: `count`, `min`, `max`, `mean`, `median`,
  and the old `precision` and `recall`.

Tests:

- `Aggregate.spec.ts`: a custom fold (the root-mean-square example from the design) gives the right value.
- `Aggregate.spec.ts`: two `start` calls on the same aggregate keep separate state. This catches a fold that shares
  state between runs or evaluations.
- `Score.spec.ts`, one `it.each` table: for each score aggregate, results with and without scores give the expected
  `Option`. Cover no scores, unscored results that must be skipped, odd and even medians, and `percentile({p: 95})`
  over `[1, 2, 3, 4]` giving `3.85`. Check default and explicit names.
- `Score.spec.ts`: `percentile` throws for `p` of `-1`, `101`, and `NaN`.
- `Label.spec.ts`, one table: cover `count` and `share` over built-in and custom labels, `share` with no results,
  default and explicit valences, and default names.
- `internal/Classify.spec.ts`: replace the old precision, recall, and median tables. Check that precision and recall
  ignore custom labels and return `Option.none()` for a zero denominator.

Verify:

- Run `direnv exec . just test workspace/tons-of-tests/src/Aggregate.spec.ts workspace/tons-of-tests/src/Score.spec.ts workspace/tons-of-tests/src/Label.spec.ts workspace/tons-of-tests/src/internal/Classify.spec.ts`
  from the repository root.
- Expected: all tests pass.

## Task 2: Define evaluations and run them

Files: `workspace/tons-of-tests/src/Test.ts`, `workspace/tons-of-tests/src/internal/Test.ts`,
`workspace/tons-of-tests/src/internal/Test.serialization.ts`, `workspace/tons-of-tests/src/TestValueError.ts`,
`workspace/tons-of-tests/src/RepositoryError.ts`, `workspace/tons-of-tests/src/internal/Test.types.spec.ts`,
`workspace/tons-of-tests/src/internal/Test.spec.ts`, `workspace/tons-of-tests/src/internal/Test.serialization.spec.ts`
Depends on: Task 1

- Replace the suite's `evaluate` and `schemas.evaluation` with an `evaluations` record. The suite keeps
  `schemas.testCase`, `testCases`, and `program` or `variants`.

  ```ts
  export type Evaluate<O, T, A, B, E = never, R = never> = (
      output: O,
      expected: T,
  ) => Effect.Effect<EvaluationResult<A, B>, E, R>;

  export type Evaluation<O, T, A, B, E = never, R = never> = {
      /** Store, compare, and show `result` and `expected` with these. */
      readonly schemas: {
          readonly result: Schema.Codec<A, unknown>;
          readonly expected: Schema.Codec<B, unknown>;
      };
      /** What a higher score means. Defaults to `Valence.NEUTRAL`. */
      readonly valence?: Valence;
      readonly evaluate: Evaluate<O, T, A, B, E, R>;
      readonly aggregates: Array.NonEmptyReadonlyArray<Aggregate<A, B>>;
  };

  export type TestResult<I = unknown, A = unknown, B = unknown, N extends string = string> = {
      id: string;
      /** Hash of the original input and expected value, shared by all results of the case. */
      hashTestCase: string;
      /** Name of the evaluation that produced this result. */
      evaluation: N;
      /** Zero-based position of the case in the suite. */
      ordering: number;
      label: Label;
      score?: number;
      input: I;
      result: A;
      expected: B;
      tags: readonly string[];
  };
  ```

- `TestSuite` holds `evaluations`, a record of `Evaluation` values. Each value has its own `A`, `B`, `E`, and `R`.
- Remove `key`, `resultOrdering`, and `timeMillis` from `TestResult`.
- Meet this type contract without type annotations in the suite:
  - Each `evaluate` gets `output` typed as the program's success type, and `expected` typed as the test case's
    expected type.
  - The error type of `Test.all` joins the errors of every program, the case stream, and every `evaluate`, plus
    library errors.
  - The service type of `Test.all` joins the services of every program, the case stream, and every `evaluate`.
  - `Test.all` emits a union with one `TestResult` type per evaluation. Checking `testResult.evaluation === 'ageError'`
    narrows `result` and `expected` to that evaluation's types.
  - A suite fails to type-check when an `evaluate` returns values its schemas don't describe, when an aggregate
    expects other result types, or when `aggregates` is `[]`.
- Infer the evaluations record as its own type parameter `V`. A type-only prototype confirmed this shape:

  ```ts
  /** Any evaluations record. `E` and `R` bound the errors and services of every `evaluate`. */
  export type Evaluations<O = any, T = any, E = any, R = any> = Readonly<
      Record<string, Evaluation<O, T, any, any, E, R>>
  >;

  /**
   * Bound for `V`. `never` accepts every `evaluate`. With `Evaluations<O, T>` here, an unannotated
   * `program` would leave `output` as `unknown`.
   */
  export type EvaluationsBound = Evaluations<never, never>;

  /** Each evaluation checked against its own schemas, with its own errors and services. */
  type EvaluationsOf<O, T, V> = {
      readonly [K in keyof V]: Evaluation<
          O,
          T,
          ResultOf<V[K]>,
          ExpectedOf<V[K]>,
          Effect.Error<EvaluateEffect<V[K]>>,
          Effect.Services<EvaluateEffect<V[K]>>
      >;
  };

  /**
   * Naked `V` is where TypeScript infers `V`. `EvaluationsOf` checks results and aggregates and types
   * `evaluate`'s parameters. `Evaluations<O, T>` lets an annotated `evaluate` fix `O` when there is no
   * program (`variants: {}`). Don't wrap any part in `NoInfer`: `O` would become `unknown`.
   */
  export type CheckEvaluations<O, T, V> = V & EvaluationsOf<O, T, V> & Evaluations<O, T>;

  export declare function all<I, O, T, V extends EvaluationsBound, S = never>(
      suite: TestSuite<I, O, T, unknown, unknown, CheckEvaluations<O, T, V>> & InferTestSuite<S>,
      options?: {variant?: string | undefined; concurrency?: number | undefined},
  ): Stream.Stream<
      TestResultOf<I, V>,
      | TestSuiteError<S>
      | EvaluationsError<V>
      | TestValueError
      | TestVariantRequired
      | TestVariantNotFound,
      TestSuiteServices<S> | EvaluationsServices<V>
  >;
  ```

  - `ResultOf`, `ExpectedOf`, and `EvaluateEffect` read `A`, `B`, and the `evaluate` effect from one entry of `V`.
  - `TestResultOf<I, V>` maps each name `K` to `TestResult<I, ResultOf<V[K]>, ExpectedOf<V[K]>, K>` and takes the
    union.
  - `EvaluationsError<V>` and `EvaluationsServices<V>` take the union over all entries.
  - `TestSuite<I, O, T, E, R, V extends EvaluationsBound = Evaluations<O, T, never, never>>` holds `evaluations: V`.
  - `InferTestSuite<S>` maps `evaluations` to `unknown`, as it maps `evaluate` today.
  - Export these types from `Test.ts`. The CLI uses them.
- Remove the shortcut that skips `evaluate` and compares values with their schema.
- Remove `TestRunResults`, `Diff`, `Test.runCollectRecord`, `Test.filterResults`, and `Test.diff`.
- Make `resultKey` internal. It now combines `hashTestCase` and `evaluation`. Only `compareRuns` uses it.
- Add a check in `internal/Test.ts`. It dies (fails with a defect, not a typed error) with an `Error` that names the
  suite and the problem when:
  - `evaluations` is empty, or an evaluation name is empty.
  - An evaluation has no aggregates, or an aggregate name is empty or used twice in that evaluation.
  - Two `Label.count` or `Label.share` aggregates of one evaluation give the same label different valences.
- `Test.all` runs this check before it reads any case, as `selectVariant` does for programs. `makeRunAggregation` in
  Task 4 runs it too.
- `Test.all` runs the program once per case. Then it runs each `evaluate` once, one after another, in declared order.
  It emits that case's results in declared order. If an `evaluate` fails, the stream fails before it emits any result
  of that case.
- Drop program timing. Remove the `Clock` reads.
- Build each result's ID from the encoded values. Include `score` only when present:

  ```ts
  makeSha256({
      hashTestCase,
      evaluation,
      label,
      input: encoded.input,
      result: encoded.result,
      expected: encoded.expected,
      ...(score === undefined ? {} : {score}),
  });
  ```

- `makeResultCodec` takes the suite. It builds one value codec per evaluation, only once. It picks the codec by
  `result.evaluation`.
  - Encoding a result of an evaluation that the suite doesn't define is a defect. `Test.all` cannot produce one.
  - Encoding checks the label, as today. If a score is present, encoding checks it with `Schema.Finite`. If that
    check fails, encoding fails with a `TestValueError` that has field `evaluation.score` and the evaluation's name.
  - A missing or `undefined` score stays absent.
  - Decoding a stored result of an evaluation that the suite doesn't define fails with `TestEvaluationNotFound`. Pass
    the decoder the run it reads, so the error can name that run.
- Change `TestValueError`:
  - Rename `key` to `evaluation`.
  - Add `evaluation.score` to the `field` values.
  - Show the evaluation in the message: `<suite>, case <n>, evaluation <name>, <field> (<operation>): <cause>`.
- Add this error to `RepositoryError.ts` and to the `RepositoryError` union:

  ```ts
  /** A stored result belongs to an evaluation the suite no longer defines. */
  export class TestEvaluationNotFound extends Schema.TaggedError<
      TestEvaluationNotFound,
      {readonly brand: unique symbol}
  >()('TestEvaluationNotFound', {
      testSuiteName: Schema.String,
      evaluation: Schema.String,
      store: Schema.Literals(['cache', 'snapshot']),
      testRunId: Schema.Int,
  }) {}
  ```

Tests:

- `Test.types.spec.ts`: replace the cases with checks of the type contract above. Cover:
  - `output` and `expected` typed from context.
  - The joined error and service types, using an `evaluate` that fails and needs a service.
  - Narrowing on `evaluation`.
  - The three rejected definitions, marked with `@ts-expect-error`.
- `Test.spec.ts`: run two evaluations over three cases. The program runs three times. Each `evaluate` runs three
  times. Results come ordered by case, then in declared order.
- `Test.spec.ts`: an `evaluate` that fails puts its error in the stream's error channel. The stream emits no result of
  that case.
- `Test.spec.ts`, `it.each` over invalid definitions: no evaluations, no aggregates, a repeated aggregate name, and one
  label with two valences. Each dies before the case stream is read.
- `Test.serialization.spec.ts`: results that differ only in score have different IDs. A missing score and a score of
  `0` also give different IDs.
- `Test.serialization.spec.ts`, `it.each` over `NaN`, `Infinity`, and `-Infinity`: the stream fails with a
  `TestValueError` whose field is `evaluation.score` and whose `evaluation` names the evaluation.
- Update the remaining tests to the new suite shape. Delete the tests for `runCollectRecord`, `Test.diff`, and the
  schema-equality shortcut.

Verify: together with Task 4.

## Task 3: Store scores and evaluation names

Files: `workspace/tons-of-tests/src/Test.repository.ts`,
`workspace/tons-of-tests/src/internal/Test.repository.sqlite.ts`,
`workspace/tons-of-tests/src/internal/test-repository-schema.ts`,
`workspace/tons-of-tests/src/internal/test-repository-fixtures.ts`,
`workspace/tons-of-tests/src/internal/test-result-stats.ts` (delete),
`workspace/tons-of-tests/src/internal/Test.repository.sqlite.spec.ts`
Depends on: Task 2

- Repository methods take the suite where they took schemas. `TestResultSchemas` describes the parts of a suite that
  they read. `getTestResultsStream` emits the suite's result union.

  ```ts
  /** Pass the suite itself. Codecs must be deterministic and require no Effect services. */
  export type TestResultSchemas<I = unknown> = {
      readonly schemas: {readonly testCase: {readonly input: Schema.Codec<I, unknown>}};
      readonly evaluations: Readonly<
          Record<
              string,
              {
                  readonly schemas: {
                      readonly result: Schema.Codec<unknown, unknown>;
                      readonly expected: Schema.Codec<unknown, unknown>;
                  };
              }
          >
      >;
  };
  ```

- Remove `withStats`, its `StatsCollector` type, and `test-result-stats.ts`.
- Change the tables in `initializeSchema`:
  - `test-results`: rename `key` to `evaluation`. Add a `score REAL` column that allows `NULL`. Change
    `idx_tr_case_key` to index `(hashTestCase, evaluation)`.
  - `test-run-results`: remove `resultOrdering` and `timeMillis`. Add `evaluationOrdering INTEGER NOT NULL`. It holds
    the evaluation's position in the suite's declaration at the time the result was saved. Change `idx_trr_run_order`
    to index `(testRun, ordering, evaluationOrdering, testResult)`.
- Bump the format markers to `{cache: 1414480723, snapshot: 1414480724}`. Old snapshots then fail with
  `RepositoryFormatError`. Old caches are discarded.
- `insertTestResults` stores `evaluationOrdering` as the index of `result.evaluation` in
  `Object.keys(suite.evaluations)`. It stores a missing score as `NULL`.
- `evaluationOrdering` is not part of `TestResult`. It keeps results ordered by case, then by declared evaluation,
  after commits and `VACUUM`. SQLite's implicit `rowid` can't do this, because `VACUUM` can change it.
- Read pages in `(ordering, evaluationOrdering, testResult)` order. Decode `NULL` scores as absent. When reading only
  matching results, match them by `(hashTestCase, evaluation)`.
- `commitTestRuns` copies `score` and `evaluationOrdering` along with the other stored values. It still copies them
  without codecs.

Tests:

- Update the existing tests to the new shapes. Delete the test "exact statistics count each case once across batches
  and release temporary tables".
- A missing score, `0`, `-1.5`, and `1e-9` survive insert, read, and commit unchanged.
- Reading a cached run or a committed run that has results for an evaluation the suite no longer defines fails with
  `TestEvaluationNotFound`. The error's `store` and `testRunId` identify that run.
- A suite with an added evaluation still reads an older run that has no results for it.
- Results keep case order, then declared evaluation order, across pages of 100.
- Keep the test "rejects an incompatible snapshot without changing it and recreates an old cache". Make it use a store
  with the previous format marker.

Verify: together with Task 4.

## Task 4: Aggregate and compare runs

Files: `workspace/tons-of-tests/src/Test.ts`, `workspace/tons-of-tests/src/internal/Test.ts`,
`workspace/tons-of-tests/src/internal/Test.spec.ts`
Depends on: Task 3

- Add `EvaluationSummary`, the summary of one evaluation in one run. Add `makeRunAggregation`, which builds these
  summaries while a run streams past:

  ```ts
  export type EvaluationSummary = {
      readonly evaluation: string;
      /** Results of this evaluation that passed the filter, one per case. */
      readonly cases: number;
      /** In declared order. */
      readonly aggregates: ReadonlyArray<{
          readonly name: string;
          /** The aggregate's valence, else its evaluation's, else `NEUTRAL`. */
          readonly valence: Valence;
          readonly format: (value: number) => string;
          /** `None` when the aggregate had nothing to report. */
          readonly value: Option.Option<number>;
      }>;
  };

  /** Dies when the suite's evaluations are invalid. See Task 2. */
  export declare const makeRunAggregation: (
      suite: {readonly name: string; readonly evaluations: EvaluationsBound},
  ) => Effect.Effect<{
      readonly add: (result: TestResult) => void;
      readonly finish: () => ReadonlyArray<EvaluationSummary>;
  }>;
  ```

- `Pick<TestSuite, …>` would not work here. It assumes `output: unknown`, and an `evaluate` that reads its output
  can't accept that.
- `makeRunAggregation` calls `start` once per aggregate per evaluation. Two evaluations that use the same `Aggregate`
  value keep separate state.
- `add` counts the result for its evaluation. It calls `step` on every aggregate of that evaluation.
- `finish` returns one summary per evaluation of the suite, in declared order. An evaluation without results gets
  `cases: 0`. Its aggregates finish from their initial state.
- `summarizeRun({run, suite, predicate?})` reads the run once and returns `ReadonlyArray<EvaluationSummary>`. It keeps
  today's check that the run is complete.
- `compareRuns({from, to, suite})` matches results by case and evaluation. A match counts as changed when its label,
  score, result, or expected value changes. Compare scores with `!==`, so a missing score and `0` differ.
- Update the doc comments of `summarizeRun` and `compareRuns`. Remove the wording about timing and label counts.

Tests:

- `summarizeRun` over a run with two evaluations gives each evaluation its own values. A `predicate` on tags changes
  the values of both.
- One aggregate value used by two evaluations gives each evaluation its own result.
- An evaluation added after the run was saved gets `cases: 0`. For it, `Score.count` gives `Some(0)` and
  `Score.median` gives `None`. An empty complete run gives such a summary for every evaluation.
- `makeRunAggregation` dies for a suite that gives one label two valences.
- `compareRuns` marks a match as changed when only the score changes, or when a score appears. Equal results stay
  unchanged.
- Update the other saved-run tests in `Test.spec.ts` to the new shapes. Remove the timing expectations.

Verify:

- Run `direnv exec . just test workspace/tons-of-tests/src` from the repository root.
- Expected: all library tests pass.

## Task 5: Show scores, valences, and aggregates

Files: `workspace/tons-of-tests/src/Show.ts`, `workspace/tons-of-tests/src/DisplayConfig.ts`,
`workspace/tons-of-tests/src/internal/DisplayConfig.ts`, `workspace/tons-of-tests/src/internal/summarize.ts`,
`workspace/tons-of-tests/src/internal/stats.ts`, `workspace/tons-of-tests/src/internal/diff.ts` (delete),
`workspace/tons-of-tests/src/internal/stats.spec.ts`, `workspace/tons-of-tests/src/internal/diff.spec.ts` (delete),
`workspace/tons-of-tests/src/internal/summarize.spec.ts` (new)
Depends on: Task 4

- Remove `labels`, `LabelDisplay`, and `LabelColor` from `DisplayConfig`. Users no longer pick colors.
- Remove `Show.summarize`, `Show.diff`, `selectColumns`, and every column name, column, and context type from
  `Show.ts`.
- Type `evaluations` in the `suite` parameter of `prepareSummary` and `prepareComparison` as `EvaluationsBound`, as
  in Task 4.
- Color labels in result rows by valence:
  - Take the label's valence from its evaluation's `Label.count` or `Label.share` aggregate for that label. Without
    one, use the default lookup from Task 1. It gives custom labels `NEUTRAL`.
  - Pick the color from this table. A new result is one with no match in the baseline.

    | Valence | Result with a match | New result |
    | --- | --- | --- |
    | positive | green | blue |
    | negative | red | yellow |
    | neutral | uncolored | cyan |

- Color a difference by `Math.sign(after - before) * valence`: green above zero, red below zero, uncolored at zero.
- `prepareSummary(rows, {suite, displayConfig, hasPrevious})` shows the columns
  `#/∑, hash, evaluation, tags, input, expected, label, score, diff result`.
  - With a baseline, it adds `label₋₁, score₋₁, diff result₋₁`.
  - Drop the `ms` column.
  - A score cell shows the exact stored number. It is empty when the result has no score.
- `prepareComparison(comparisons, {from, to, suite, displayConfig})` shows the columns
  `#/∑, change, evaluation, input, from label, from score, from expected, from result, to label, to score, Δ score, to expected, to result`.
  - `Δ score` is `to - from`, formatted with `formatNumber` and colored by the evaluation's valence.
  - `Δ score` stays empty when either side is missing or has no score.
  - Added rows show the `to label` in the new-result colors.
- Add `Show.stats({summaries, displayConfig})` for one run. Its title is `STATS`. Its columns are `evaluation`,
  `cases`, and then the aggregate names.
- Rewrite `Show.runSummaries({summaries, displayConfig})` for several runs. Its title is `RUN STATISTICS`. Its columns
  are `suite`, `variant`, `run`, `source`, `status`, `evaluation`, `cases`, and then the aggregate names. It shows one
  row per evaluation per run. A summary without a run shows one row of `-`, as today. Drop the `results` column.

  ```ts
  export type RunSummary = {
      readonly name: string;
      readonly variant: string;
      readonly source: 'fresh' | 'cache' | 'snapshot';
      readonly retired: boolean;
      /** `None` when the variant has no baseline. */
      readonly summary: Option.Option<{
          readonly run: TestRun;
          readonly evaluations: ReadonlyArray<EvaluationSummary>;
      }>;
  };
  ```

- `Show.stats` and `Show.runSummaries` share these rules:
  - Order aggregate columns by first appearance. Walk the evaluations in declared order, and each evaluation's
    aggregates in declared order.
  - A cell is empty when its evaluation has no aggregate of that name. It shows `-` when the value is `None`.
    Otherwise it shows `format(value)`, uncolored.
  - Neither table has a `Total` row.
- Add `Show.diffStats({before, after, displayConfig})`, where `before` is
  `Option.Option<ReadonlyArray<EvaluationSummary>>`. Its title is `DIFF`. Its columns are `evaluation`, `aggregate`,
  `before`, `after`, and `Δ`.
  - It shows one row for each aggregate of each evaluation in `after`, in order. The `before` value comes from the
    aggregate with the same evaluation and name. The CLI builds both sides from the same suite, so they have the same
    evaluations and aggregates.
  - `Δ` is `after - before`, shown with the aggregate's `format` and colored by its valence.
  - A side shows `-` when it has no value or when there is no baseline. `Δ` then shows `-` too.

Tests:

- Replace `internal/stats.spec.ts`. Run `Show.runSummaries` with `colorize: false` over two runs and two evaluations.
  Compare the whole table string. Check declared column order, empty cells for missing aggregates, `-` for `None`, no
  `Total` row, and one `-` row for a summary without a run.
- `internal/stats.spec.ts`, `it.each` over valence and direction: `Show.diffStats` colors `Δ` green, red, or not at
  all. A `None` side shows `-` for `Δ`.
- `internal/summarize.spec.ts`, `it.each`: check the label color for each valence source (a `Label.count` aggregate,
  a built-in default, a custom label), each for a result with a match and a new result. Run `prepareSummary` with
  `NodeServices.layer` inside `Effect.scoped`, then compare the label cell.
- `internal/summarize.spec.ts`: `prepareComparison` shows a colored `Δ score` for matched rows with scores. It leaves
  `Δ score` empty for added rows and when one side has no score.

Verify:

- Run `direnv exec . just test workspace/tons-of-tests/src` from the repository root.
- Expected: all library tests pass.

## Task 6: Update the CLI commands

Files: `workspace/tons-of-tests-cli/src/Config.ts`, `workspace/tons-of-tests-cli/src/common.ts`,
`workspace/tons-of-tests-cli/src/test-run.ts`, `workspace/tons-of-tests-cli/src/summarize.ts`,
`workspace/tons-of-tests-cli/src/diff.ts`, `workspace/tons-of-tests-cli/src/stats.ts`,
`workspace/tons-of-tests-cli/src/commit.ts`, `workspace/tons-of-tests-cli/src/index.ts`, every
`workspace/tons-of-tests-cli/src/*.spec.ts`, `workspace/tons-of-tests-cli/src/fixtures/cache-lifecycle.ts`
Depends on: Task 5

- Change the generic parameters of `AppConfigShape`, `CLI.run`, `CLI.effect`, `CLI.effectNoDeps`, `buildLayer`,
  `getBaselineRun`, and the command builders to `<I, O, T, V extends EvaluationsBound, S>`:

  ```ts
  export type AppConfigShape<
      I = unknown,
      O = unknown,
      T = unknown,
      V extends EvaluationsBound = Evaluations<O, T, never, never>,
      S = TestSuite<I, O, T, never, never, Evaluations<O, T, never, never>>,
  > = {
      testSuite: TestSuite<I, O, T, unknown, unknown, CheckEvaluations<O, T, V>> & InferTestSuite<S>;
      // dbPath, cachePath, displayConfig, concurrency as today
  };
  ```

- `CLI.run` adds a second view of the suite with no services anywhere:
  `config: AppConfigShape<I, O, T, V, S> & {testSuite: TestSuite<I, O, T, unknown, never, Evaluations<O, T, unknown, never>>}`.
- Inline suites, written directly in the call, must still meet the Task 2 type contract.
- `CLI.run` accepts only suites whose programs, case stream, and `evaluate` functions need no services.
- Update the `displayConfig` doc comment in `Config.ts`: colors follow the valences of the suite's evaluations.
- Replace `--keys` with `--evaluations`. If the user passes a name that the suite doesn't define, fail with
  `InvalidCommandOptions` before running anything.
- Validate `--labels` with `PT.Label.LabelSchema`.
- Apply the filters like this:
  - Result rows use `--evaluations`, `--labels`, `--tags`, and `--all-tags`, as today. In a diff, row filters use the
    `to` result when present and the `from` result for removed rows.
  - Aggregates use `--evaluations`, `--tags`, and `--all-tags`. They ignore `--labels`. In a diff, the `from`
    aggregation filters by the tags stored with each `from` result, and the `to` aggregation by the tags stored with
    each `to` result.
  - Add one sentence to the `--labels` description: aggregates ignore this filter.
  - Remove `--labels` from `stats`, because `stats` shows no result rows.
  - Reports show summaries only for the selected evaluations.
- If `run:<id>` names a run of another suite, `resolveRun` fails with `InvalidCommandOptions`. Use the message that
  `commit` uses today, and remove `commit`'s own check.
- `stats --runs` and `diff --from/--to` then read only this suite's runs. Variants are how a suite compares programs,
  and runs of other suites have other evaluations.
- `prepareRunReport` serves both `prepareReport` (fresh or cached runs) and `prepareSavedReport` (`--from`/`--to`).
  It still reads the comparison stream once.
  - It adds each row's `to` side to one aggregation from `makeRunAggregation`. In diff mode, it adds each row's
    `from` side to a second one.
  - Then it applies the row filters. `summarize` hides removed rows. `diff` hides unchanged rows.
  - So diff aggregates include unchanged results.
  - It returns `{count, chunks, run, after, before}`. `after` holds the `to` side's summaries. `before` is
    `Option.Option<ReadonlyArray<EvaluationSummary>>`: the `from` side's summaries in diff mode with a baseline, and
    `None` in summarize mode or without a baseline.
- `summarize` prints the rows, then `PT.Show.stats` for `after`.
- `diff` prints the rows, then the line `Aggregates over all filtered results, including unchanged ones:`, then
  `PT.Show.diffStats`. `--exit-on-diff` still counts visible rows.
- `summarizeRuns` builds `PT.Show.RunSummary` values with `PT.Test.summarizeRun`, using the aggregate filter. Set
  `retired` to `!configured.includes(run.variant)`.
- When reading a run fails with `TestEvaluationNotFound` and its `store` is `cache`, fail with `InvalidCommandOptions`
  and this message:
  `<suite> / <variant>: the cached attempt has results for evaluation "<name>", which the suite no longer defines. Run without --cached.`
  - Do this in `prepareReport` and in the variant branch of `summarizeRuns`.
  - Pass every other error through unchanged.
  - Only a reused cache attempt can hit this case, so the hint to run without `--cached` always applies.
- Update the command descriptions of `summarize`, `diff`, and `stats`. Remove "Statistics count visible changes only"
  and "Count all filtered results".

Tests:

- Update every CLI test to the new suite shape. Replace assertions on label-count, precision, and timing columns with
  assertions on aggregate columns.
- Rewrite the tests that allowed other suites so they use this suite's runs. These are "explicit runs preserve order,
  use independent filters, and allow other suites" and "compares rich saved runs across batches and suites ...".
- `diff --labels FP` shows only `FP` rows. The `DIFF` table's `before` and `after` include unchanged and non-`FP`
  results. This catches aggregates computed over visible rows only.
- `summarize --evaluations ageError` shows only `ageError` rows and summaries.
- `summarize --evaluations missing` fails with `InvalidCommandOptions` before the program runs: the program's call
  count is 0.
- `stats --runs run:<id>` and `diff --from run:<id> --to <variant>` fail with `InvalidCommandOptions` when the run
  belongs to another suite.
- After an evaluation is removed from the suite, `summarize --cached` fails with the `InvalidCommandOptions` above.
  `summarize` without `--cached` succeeds.
- `stats --labels TP` fails with a CLI parse error.
- `index.spec.ts`: extend "preserves all program and case-stream channels in inline CLI suites" with an `evaluate`
  that fails and needs a service. Check that its error and service join `CLI.effect`'s types.

Verify:

- Run `direnv exec . just test workspace/tons-of-tests-cli/src` from the repository root.
- Expected: all CLI tests pass.

## Task 7: Update the examples

Files: `workspace/examples/src/with-cli/complex.ts`, `workspace/examples/src/with-cli/custom-labels.ts`,
`workspace/examples/src/with-cli/multiple-results.ts`, `workspace/examples/src/with-cli/simple-effect.ts`,
`workspace/examples/src/with-cli/simple-run.ts`, `workspace/examples/src/with-cli/variants.ts`,
`workspace/examples/src/with-cli/numeric-scoring.ts` (new)
Depends on: Task 6

- Rewrite each suite with `evaluations`. Give each evaluation `Classify.precision()` and `Classify.recall()`.
- `custom-labels.ts`: replace `displayConfig.labels` with
  `Label.count({label: 'failure-timeout', valence: Valence.NEGATIVE})`.
- `multiple-results.ts`: use one evaluation per field: `budget`, `authority`, `need`, and `timeline`.
- `variants.ts`: update the doc comment. It must say that diff aggregates include unchanged results and that `stats`
  has no `--labels` option.
- Add `numeric-scoring.ts` with the design's example. Give it an `estimatePerson` program that returns fixed values,
  so the example runs without an LLM. This file type-checks the design's public API.

Verify: together with Task 8.

## Task 8: Run all checks

Depends on: Task 7

Verify:

- Run `direnv exec . just check-fix` from the repository root.
- Run `direnv exec . just verify` from the repository root.
- Expected: lint, format, typecheck (including type tests and examples), all tests, and the build pass.
