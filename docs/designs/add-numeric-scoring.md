Before editing, read and follow skill: ts-design-document. Get user approval for every change in meaning.

# Add Numeric Scoring

## Motivation

Today, tons-of-tests forces users into a confusion-matrix style of test evaluation. Though we allow
custom evaluation, which allows users to map anything to confusion labels, not
everything fits into this model. We've come across use cases where confusion
labels are _useful_, but what we actually need to track is numerical performance.

## Solution

- Each evaluation result can carry a numeric score next to its label.
- The user decides how results are scored, which aggregates are reported, and whether higher or lower is better.
  If they pick a useless combination, that's their call, not ours.
- We make it easy to pick sensible aggregates by shipping common ones.

## Example

One suite that uses the whole API:

```ts
import {Aggregate, Classify, Label, Score, Valence} from '@creative-introvert/tons-of-tests';
import * as CLI from '@creative-introvert/tons-of-tests-cli';
import {Effect, Option, Schema} from 'effect';

const Person = Schema.Struct({
    age: Schema.Number,
    occupation: Schema.NullOr(Schema.String),
});

const classifyOccupation = Classify.makeClassify({
    isEqual: Schema.toEquivalence(Schema.NullOr(Schema.String)),
});

// Custom aggregates are folds. `Aggregate.make` infers the state and hides it from the suite.
// Without a valence, an aggregate uses its evaluation's valence.
const rootMeanSquare = Aggregate.make({
    name: 'rms',
    initial: () => ({sumSq: 0, n: 0}),
    step: (state, {score}) =>
        score === undefined ? state : {sumSq: state.sumSq + score ** 2, n: state.n + 1},
    finish: ({sumSq, n}) => (n === 0 ? Option.none() : Option.some(Math.sqrt(sumSq / n))),
});

CLI.run({
    testSuite: {
        name: 'estimate-person',
        // Unchanged: cases, tags, program (or variants), and the test case schemas.
        testCases: [
            {input: 'Retired teacher, 67, ...', expected: {age: 67, occupation: 'teacher'}, tags: ['retired']},
        ],
        program: estimatePerson, // (description: string) => Effect<Person, E, R>
        schemas: {testCase: {input: Schema.String, expected: Person}},

        // Non-empty record. The names (`ageError`, `occupationMatch`) are yours, we don't expect any.
        // Reports filter by them, e.g. `--evaluations ageError`.
        evaluations: {
            ageError: {
                // Per evaluation. We store, compare, and show `result` and `expected` with these.
                schemas: {result: Schema.Number, expected: Schema.Number},
                // What a higher score means. Defaults to NEUTRAL.
                valence: Valence.NEGATIVE,
                // `output` and `expected` are typed from `program` and `testCases`.
                // Returns one result per case. Its errors and services join the suite's.
                evaluate: (output, expected) =>
                    Effect.succeed({
                        result: output.age,
                        expected: expected.age,
                        label: Math.abs(output.age - expected.age) <= 2 ? 'TP' : 'FP',
                        // Optional. Must be finite, and doesn't go through the schemas.
                        score: Math.abs(output.age - expected.age),
                    }),
                // Non-empty. Built-ins are functions that take one optional options object.
                aggregates: [
                    Score.median(),
                    Score.percentile({p: 95}), // column: p95
                    Score.percentile({p: 99, name: 'worst 1%'}),
                    Score.count(), // how many results had a score
                    Classify.precision(),
                    rootMeanSquare,
                ],
            },
            occupationMatch: {
                schemas: {result: Schema.NullOr(Schema.String), expected: Schema.NullOr(Schema.String)},
                evaluate: (output, expected) =>
                    Effect.succeed({
                        result: output.occupation,
                        expected: expected.occupation,
                        // Custom labels sit next to the confusion labels.
                        label:
                            output.occupation === 'unknown'
                                ? 'refused'
                                : classifyOccupation(output.occupation, expected.occupation),
                    }),
                aggregates: [
                    // Only read TP, FP, and FN. `refused` drops out.
                    Classify.precision(),
                    Classify.recall(),
                    // Custom labels get their valence here. TP/TN default to POSITIVE, FP/FN to NEGATIVE.
                    Label.share({label: 'refused', valence: Valence.NEGATIVE}),
                    Label.count({label: 'TP'}),
                ],
            },
        },
    },
    dbPath: 'estimate-person.db',
});
```

Stored and compared results carry their evaluation's name (formerly `key`), and narrow by it:

```ts
if (testResult.evaluation === 'ageError') {
    testResult.result; // number
}
```

## One suite, not two

- Scoring is part of the existing suite. There is no separate scoring suite.
- Labels stay useful even when the numbers are what we track. Separate suites would force users to pick one and lose
  the other.
- With separate suites, a user who wants both has to run their program twice. That hurts when the program is an LLM call.
- One suite keeps one run, one cache, one snapshot, and one diff.

## Scores

- `evaluate` can return a `score` with each result:

  ```ts
  export type EvaluationResult<A, B> = {
      readonly result: A;
      readonly expected: B;
      readonly label: Label;
      readonly score?: number | undefined;
  };
  ```

- A `score` of `undefined` means no score. Then `evaluate` can write `score: hasScore ? x : undefined`, which
  `exactOptionalPropertyTypes` would reject for `score?: number`.
- `label` stays required. That keeps one result shape. A suite that only cares about numbers still returns a label.
- The user decides what a score means, for example the absolute error between `result` and `expected`.
- `evaluate` returns an `Effect`. Scoring often has to call something, for example an LLM that judges the output:

  ```ts
  export type Evaluate<O, T, A, B, E = never, R = never> = (
      output: O,
      expected: T,
  ) => Effect.Effect<EvaluationResult<A, B>, E, R>;
  ```

- Errors and services from `evaluate` become part of the suite's errors and services, like those from `program`.
- A result changes when its label, score, result, or expected value changes.
- We compare scores exactly. If tiny float differences don't matter, the user rounds the score in `evaluate`.
- Scores must be finite and JSON-encodable. If they're not, encoding the result fails.
- Scores don't go through the user's schemas. We check them ourselves.
- Two results that differ only in score are different results. We store and compare them as such.
- If a score isn't finite, encoding fails with an error that names the evaluation.

## Evaluations

- A suite has a non-empty record of evaluations. Each one has its own schemas, `evaluate`, valence, and aggregates.
- Evaluation names are static, and they're the user's. We don't expect or reserve any names.
- Each evaluation produces exactly one result per case.
- Each evaluation has its own `result` and `expected` schemas, since evaluations look at different parts of the output.
  The suite keeps the test case schemas.
- There's only the record form, even for a single evaluation. One shape keeps the API and the types simple.
- We drop the shortcut that skips `evaluate` and compares values by schema. Every evaluation needs its own `evaluate`
  and aggregates anyway.
- Once a suite is defined, its evaluations shouldn't change, apart from how they're implemented. Adding an evaluation
  is fine, older runs just have no results for it. Removing or renaming one means we can't read older runs that have
  it, so reading them fails. The user's schemas can accept older values, but that's their call, not ours.
- Results are listed by case, then in the declared order of evaluations. Results don't carry their position, their
  evaluation name says which one they are.
- We pick the schemas for stored results by evaluation name. A name the suite doesn't have fails.
- `--cached` can reuse a run that still has a removed evaluation. Reading it fails, and the error says to run without
  `--cached`.

## Labels and tags

- `evaluate` picks one label for each result. A label is the outcome of that result, e.g. `TP` or `refused`.
- Labels are categories. The confusion labels are one set of categories that comes with precision and recall as
  aggregates.
- Custom labels make sense without a confusion matrix. Diff rows show results moving between labels, filters select
  them, and `Label.count` and `Label.share` count them.
- Tags work as before.
- CLI flags follow the new terms, e.g. `--keys` becomes `--evaluations`.

## Aggregates

- Each evaluation has a non-empty list of aggregates.
- We never aggregate across evaluations. Different evaluations measure different things.
- Reports have no `Total` row.
- Aggregates are folds with a name. `Aggregate.make` takes the fold and hides its state type from the suite:

  ```ts
  export declare const make: <S, A = unknown, B = unknown>(options: {
      readonly name: string;
      readonly valence?: Valence;
      readonly initial: () => S;
      readonly step: (state: S, result: EvaluationResult<A, B>) => S;
      readonly finish: (state: S) => Option.Option<number>;
  }) => Aggregate<A, B>;
  ```

- Aggregate names must be unique within an evaluation. Reports and diffs use them as column headers.
- Built-in default names: `median`, `mean`, `min`, `max`, `p95` for `Score.percentile({p: 95})`, `scored` for
  `Score.count`, `count:TP` for `Label.count({label: 'TP'})`, `share:refused` for `Label.share({label: 'refused'})`,
  `precision`, and `recall`.
- We read each run once and call `step` on every aggregate of the result's evaluation. Each evaluation and each run
  gets its own state.
- Folds keep memory low, because an aggregate only holds what it needs. If users want every result in an array, they
  can collect them in the state. That's their call, not ours.
- We don't pass a `Stream` to aggregates. Every aggregate would need its own stream, so we'd have to split one read into
  many streams, or read the run again for every aggregate.
- Aggregates are pure, so no errors and no services.
- `--labels` only picks which result rows we show. Aggregates ignore it, since label aggregates over label-filtered
  results always come out the same. `--tags` and `--evaluations` still apply.
- An aggregate returns `Option.none()` when there's nothing to report, e.g. a median when no result has a score.
- We ship common aggregates: `Score.median`, `Score.mean`, `Score.min`, `Score.max`, `Score.percentile({p})`,
  `Score.count`, `Label.count({label})`, and `Label.share({label})`. Score aggregates only look at results that have a
  score. Users can write their own.
- `Label.count({label})` counts results with that label. `Label.share({label})` is the fraction of the evaluation's
  results with that label. Shares stay comparable when the number of cases changes, counts don't.
- Label counts are aggregates too. There's one aggregate per label, and we don't add a column for every label we find.
  A label nobody counts still shows up in diff rows and filters.
- We don't ship one aggregate for all label counts. It would return many numbers, its columns would depend on the
  run, and there's no place for each label's valence.
- `Score.count` counts results with a score. Put it next to other score aggregates to see how many results were left
  out.
- `Score.median` and `Score.percentile({p})` have to keep every score of an evaluation, since exact percentiles need
  all values. The other shipped aggregates don't.
- Precision and recall are shipped aggregates too, for example `Classify.precision` and `Classify.recall`.
  We treat them like any other aggregate, instead of as built-in stats.
- Like any aggregate, they apply to one evaluation. Reports have no run-wide precision or recall.
- Precision and recall only read `TP`, `FP`, and `FN`. Results with custom labels drop out. Users who want custom
  labels counted differently write their own aggregate. We don't ship a mapping parameter, it's too specific.
- We store scores, not aggregate results. Reports compute aggregates when they're shown, so changing a suite's
  aggregates also applies to older runs.

## Valence

- Valence says whether more is better (`positive`), less is better (`negative`), or neither (`neutral`).
- For a label, it's about how many results have that label. For an evaluation, it's about its score's value.
- Valence is not just for display. It describes what results mean.
- We expose valence as `Valence.POSITIVE`, `Valence.NEUTRAL`, and `Valence.NEGATIVE`, which are `1`, `0`, and `-1`.
  That way, `sign(after - before) * valence` tells a diff whether a change is better or worse.
- Each evaluation declares its valence. Aggregates without their own valence use it, e.g. `Score.median`.
- Aggregates can set their own valence. Precision is always `POSITIVE`, `Score.count` is `NEUTRAL`. Users don't set
  valence on shipped aggregates, except to give a custom label one through `Label.count` and `Label.share`.
- Colors follow from valence, and from whether a result is new, i.e. has no match in the baseline. We pick them, users
  don't: positive is green (new: blue), negative red (new: yellow), neutral uncolored (new: cyan).
- A result's label takes its valence from its evaluation's `Label.count` or `Label.share` for that label, then from
  the built-in defaults, then neutral. If an evaluation gives one label two different valences, the suite fails to
  start.
- The display settings have no label settings anymore.
- `Label.count` and `Label.share` take a valence. `TP` and `TN` default to positive, `FP` and `FN` to negative, and
  custom labels to neutral. Evaluations default to neutral.

## What we store

- We store what `evaluate` returns, not the program's full output.
- Changing `evaluate`, for example an LLM judge's prompt, means running the program again.
- Storing every output is expensive, and we have no use case for scoring old outputs again yet.

## Storage

- This is a breaking release, so we change the SQLite schemas however we need, without migrations.
- We bump the store format marker, so old stores fail with a format error instead of being read wrong.

## No timing

- Reports don't track how long the program takes.
- Timing was a stand-in for benchmarking. Benchmarking belongs in a separate tool.
- Timing doesn't fit evaluations. The program runs once per case, but a case has many results.
- We drop the timing fields from stats and stored results.

## Result rows

- Result rows show `evaluation` instead of `key`.
- Summary rows add `score`, and `score₋₁` when there's a baseline.
- Diff rows add `from score`, `to score`, and `Δ score`. `Δ score` is colored by the evaluation's valence, and stays
  empty when either side has no score.

## Diff

- Diff stats have one row per evaluation and aggregate, with `before`, `after`, and `Δ` columns. Three numbers per
  aggregate fit better as rows than as columns.
- We compute aggregates over the whole filtered run, not just the changed results. An aggregate over only the changed
  results tells you nothing about the run.
- `Δ` is colored by the aggregate's valence, or the evaluation's if the aggregate has none: green if better, red if
  worse, no color if neutral.
- If either side is `Option.none()`, we show `-` and no difference.
- Diff stats include unchanged results, even though the diff doesn't show them.
- We only compare runs of the configured suite. Variants are how a suite compares programs. Runs of other suites have
  other evaluations.

## Run summary

- The run summary shows one row per evaluation for each run.
- Each aggregate name gets a column. Evaluations without that aggregate leave the cell empty. `-` means the aggregate
  had nothing to report.
- Columns follow the order in which evaluations and their aggregates are declared.
- We drop the `results` column. Each evaluation has exactly one result per case, so it always matches `cases`.
- A variant without a baseline keeps a single row, as today.
- If the table gets noisy, users show one evaluation with `--evaluations`.
- `summarize` ends with the same table, without the run columns.

## What goes away

- Everything that collects a whole run in memory: `Test.runCollectRecord`, `Test.filterResults`, `TestRunResults`, and
  `Show.summarize`. Aggregates are folds, so reports stream.
- Run-wide stats: `Classify.Stats`, `Test.diff`, `Diff`, and `Show.diff`. We never aggregate across evaluations.
- Stats in the repository, `withStats`. Aggregates are pure folds, so the repository only stores and reads results.
- Column selection: `selectColumns` and its column name types. Columns come from aggregates.
- Automatic label columns, including zero counts for `TP`, `TN`, `FP`, and `FN`. Label counts are aggregates.
