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
      readonly key: string;
      readonly result: A;
      readonly expected: B;
      readonly label: Label;
      readonly score?: number;
  };
  ```

- `label` stays required. That keeps one result shape. A suite that only cares about numbers still returns a label.
- The user decides what a score means, for example the absolute error between `result` and `expected`.
- `evaluate` returns an `Effect`. Scoring often has to call something, for example an LLM that judges the output:

  ```ts
  export type Evaluate<O, T, A = O, B = T, E = never, R = never> = (
      output: O,
      expected: T,
  ) => Effect.Effect<Array.NonEmptyReadonlyArray<EvaluationResult<A, B>>, E, R>;
  ```

- Errors and services from `evaluate` become part of the suite's errors and services, like those from `program`.
- A result changes when its label, score, result, or expected value changes.
- We compare scores exactly. If tiny float differences don't matter, the user rounds the score in `evaluate`.

## Aggregates

- The suite declares aggregates for each evaluation key.
- We never aggregate across keys. Different keys measure different things.
- An aggregate gets all results of one key, so it can use labels, scores, or values:

  ```ts
  export type Aggregate<A, B> = (
      results: Array.NonEmptyReadonlyArray<EvaluationResult<A, B>>,
  ) => Option.Option<number>;
  ```

- We only call an aggregate when its key has at least one result, so user aggregates don't need to handle empty input.
- An aggregate returns `Option.none()` when it has nothing to report, for example a median when no result has a score.
- We ship common aggregates, such as `Score.median`, `Score.mean`, `Score.min`, `Score.max`, and `Score.percentile(p)`.
  They only use results that have a score. Users can write their own.
- Precision and recall are shipped aggregates too, for example `Classify.precision` and `Classify.recall`.
  We treat them like any other aggregate, instead of as built-in stats.
- Like any aggregate, they apply to one key. Reports have no run-wide precision or recall.
- We store scores, not aggregate results. Reports compute aggregates when they're shown, so changing a suite's aggregates
  also applies to older runs.
- Example: a suite measuring absolute error reports both the median and the maximum:

  ```ts
  scores: {
      age: {
          valence: 'negative',
          aggregates: {median: Score.median, max: Score.max},
      },
  },
  ```

## Valence

- Valence says whether more is better (`positive`), less is better (`negative`), or neither (`neutral`).
- For a label, it's about how many results have that label. For a score key, it's about the score's value.
- Valence is not just for display. It describes what results mean, so it lives on the suite, next to the labels and
  scores it describes.
- Colors stay in the display settings.
- `TP` and `TN` default to positive, `FP` and `FN` to negative. Custom labels and score keys default to neutral.

## What we store

- We store what `evaluate` returns, not the program's full output.
- Changing `evaluate`, for example an LLM judge's prompt, means running the program again.
- Storing every output is expensive, and we have no use case for scoring old outputs again yet.

## No timing

- Reports don't track how long the program takes.
- Timing was a stand-in for benchmarking. Benchmarking belongs in a separate tool.
- Timing doesn't fit evaluation keys. The program runs once per case, but a case has many results.
- We drop the timing fields from stats and stored results.

## Open Questions

- **Diff:** What does a diff show for scores? One idea: before, after, and the difference for each key and aggregate,
  colored by valence.
