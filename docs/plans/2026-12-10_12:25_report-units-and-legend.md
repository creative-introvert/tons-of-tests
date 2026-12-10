Before revising, follow skill: ts-plan and get user approval. Delete this plan after implementation.

# Plan: Show units and descriptions in reports

## Goal

- Report readers can't tell the unit of a measure or an aggregate. In the STATS table, `mean 15.93` could be a percentage, a price, or a count. Custom aggregates such as `bias` or `in-range` also have no explanation.
- After this change:
  - An evaluation can set the `unit` of its measure, such as `%` or `ms`.
  - Aggregates use their evaluation's unit unless they set their own. `unit: null` means no unit.
  - `format` receives the value and the unit, so callers can print `$12.50` or `1.2 kB`.
  - The RESULTS and comparison tables show the unit after each measure.
  - Evaluations and aggregates can have a `description`. A LEGEND table under STATS lists them.
- Reports compute stats each time they show a run. Stats are not stored, so no saved data changes.

## Out Of Scope

- `README.md` and `MIGRATION_GUIDE.md`. The repository rules forbid editing them unless the user asks.

## Task 1: Add `unit`, `description`, and a two-argument `format` to `Aggregate`

Files: `workspace/tons-of-tests/src/Aggregate.ts`, `workspace/tons-of-tests/src/internal/common.ts`

- Add `withUnit` to `internal/common.ts`. When there is a unit, it appends ` <unit>` to the formatted text. Tasks 1 and 4 use it.

```ts
/** Appends a space and `unit` when there is a unit. */
export const withUnit = (text: string, unit: string | undefined): string =>
    unit === undefined ? text : `${text} ${unit}`;
```

- Change the `Aggregate` type:

```ts
export type Aggregate<A = unknown, B = unknown> = {
    readonly name: string;
    readonly valence?: Valence;
    /**
     * Without one, the aggregate uses its evaluation's unit.
     * `null` means no unit. Counts and ratios use `null`.
     */
    readonly unit?: string | null;
    /** Reports list it in the LEGEND table under STATS. */
    readonly description?: string;
    readonly label?: Label;
    /**
     * `unit` is the aggregate's unit, else its evaluation's. `undefined` means
     * no unit. Diff stats also format `Δ` with this function.
     */
    readonly format: (value: number, unit: string | undefined) => string;
    readonly start: () => {
        readonly step: (result: EvaluationResult<A, B>) => void;
        readonly finish: () => Option.Option<number>;
    };
};
```

- `Aggregate.make` accepts optional `unit`, `description`, and `format` with the same types.
  - Copy `unit` and `description` only when they are set. `exactOptionalPropertyTypes` is on, so use the spread pattern that `make` already uses for `valence`.
  - Default `format`: `(value, unit) => withUnit(formatNumber(value), unit)`. Update the doc on the `format` option to say that the default appends the unit.

Tests: Task 3 checks the default `format` and the unit fallback through `Test.makeRunStats` and `Show.stats`.

Verify: `makeRunStats` doesn't type-check until Task 3 binds the unit into `format`. Task 3 runs the typecheck.

## Task 2: Give built-in aggregates the right unit and a `description` option

Files: `workspace/tons-of-tests/src/Measure.ts`, `workspace/tons-of-tests/src/Label.ts`, `workspace/tons-of-tests/src/Classify.ts`
Depends on: Task 1

- These aggregates are counts or ratios, so they set `unit: null`:
  - `Label.count`, `Label.share`
  - `Classify.precision`, `Classify.recall`
  - `Measure.count`
- `Measure.mean`, `min`, `max`, `percentile`, and `median` don't set `unit`. They use their evaluation's unit.
- Every built-in accepts an optional `description` and passes it to `Aggregate.make`.
- The `Measure` helpers also accept an optional `format` and pass it to `Aggregate.make`. Users need this for units that go before the number, such as `$`.
  - Change the private `fold` helper to take these options instead of only `name`.
  - `median` passes its options on to `percentile`.
- Extend the comment at the top of `Measure.ts` to say: measure aggregates use their evaluation's valence and unit, and `Measure.count` has no unit.

Tests: Task 3 checks that `Measure.mean` uses the evaluation's unit and that `Label.share` has none.

## Task 3: Add `unit` and `description` to evaluations and resolve units in run stats

Files: `workspace/tons-of-tests/src/Test.ts`, `workspace/tons-of-tests/src/internal/Test.ts`, `workspace/tons-of-tests/src/internal/Test.spec.ts`, `workspace/tons-of-tests/src/internal/stats.spec.ts`
Depends on: Task 2

- Add two fields to `Evaluation` in `Test.ts`, next to `valence`:

```ts
/**
 * Unit of `measure`, such as `%` or `ms`. Reports show it after each measure.
 * Aggregates use it unless they set their own `unit`.
 */
readonly unit?: string;
/** What the evaluation measures. Reports list it in the LEGEND table under STATS. */
readonly description?: string;
```

- Add `description` to `EvaluationStats`, for the evaluation and for each aggregate.
- Keep `format` with one argument. `makeRunStats` passes the unit in, so the report code doesn't need it.

```ts
export type EvaluationStats = {
    readonly evaluation: string;
    readonly description?: string;
    readonly cases: number;
    readonly aggregates: ReadonlyArray<{
        readonly name: string;
        readonly valence: Valence;
        readonly description?: string;
        /** Formats a value with the aggregate's unit. */
        readonly format: (value: number) => string;
        readonly value: Option.Option<number>;
    }>;
};
```

- In `makeRunStats` (`internal/Test.ts`), work out each aggregate's unit and bind it into `format`:

```ts
const aggregateUnit =
    aggregate.unit === null ? undefined : (aggregate.unit ?? unit);
// …
format: (value: number) => aggregate.format(value, aggregateUnit),
```

- In `makeRunStats`, copy the evaluation's `description` and each aggregate's `description` only when they are set.
- In `findEvaluationsProblem` (`internal/Test.ts`), reject an empty `unit` or `description` on an evaluation or an aggregate. Follow the message style of the existing checks, for example `evaluation "price" has an empty unit`.
  - `unit: ''` would print an extra space after every value. Use `null` to say "no unit".
  - An empty description would print an empty LEGEND row.

Tests:

- `Test.spec.ts`: add four cases to the `dies for $problem before consuming cases or aggregating` table:
  - an empty evaluation unit
  - an empty aggregate unit
  - an empty evaluation description
  - an empty aggregate description

  Each case checks that the suite dies before it reads any case.
- `stats.spec.ts`: add an `it.effect.each` test. Each case builds a suite with one evaluation, passes one result with label `TP` and measure `2.5` through `Test.makeRunStats`, and reads the aggregate's cell from `Show.stats`. A bug in the unit fallback or in `null` handling changes the cell.

| Evaluation `unit` | Aggregate | Cell |
| --- | --- | --- |
| `'%'` | `Measure.mean()` | `2.50 %` |
| none | `Measure.mean()` | `2.50` |
| `'%'` | `Label.share({label: 'TP'})` | `1.00` |
| `'%'` | `Aggregate.make({unit: 'ms', …})` | `2.50 ms` |
| `'$'` | ``Measure.mean({format: (value, unit) => `${unit}${value.toFixed(2)}`})`` | `$2.50` |

- `stats.spec.ts`: in `shows from, to, and Δ with the format given to Aggregate.make`, replace ``format: value => `${value} ms` `` with `unit: 'ms'` and ``format: (value, unit) => `${value} ${unit}` ``. Keep the expected row. The test then proves that diff stats pass the unit when they format `from`, `to`, and `Δ`.

Verify:

- Run `direnv exec . just typecheck` from the repository root.
- Expected: no type errors. The existing one-argument `format` functions in `Label.ts`, `Classify.ts`, and the specs still fit the new type.
- Run `direnv exec . just test workspace/tons-of-tests/src/internal` from the repository root.
- Expected: all tests pass.

## Task 4: Show the unit in the RESULTS and comparison tables

Files: `workspace/tons-of-tests/src/internal/summarize.ts`, `workspace/tons-of-tests/src/internal/summarize.spec.ts`
Depends on: Task 3

- Rename `makeValences` to `makeEvaluationLookup`. Add `unit(evaluation): string | undefined` to it. `unit` returns the evaluation's `unit`, or `undefined` when the evaluation has none.
- `showMeasure` takes the unit and returns `withUnit(String(result.measure), unit)`. An empty measure stays `''`.
  - Keep `String(measure)`. The test `shows each row’s exact measure and baseline measure` needs the exact value, such as `1e-9`.
- `prepareResults` passes the unit of the result's evaluation to `showMeasure` for `measure` and `baseline measure`.
- `prepareComparison` does the same for `from measure` and `to measure`. `Δ measure` shows `withUnit(formatNumber(delta), unit)` inside `colorChange`.

Tests:

- `summarize.spec.ts`: copy `suite` and set `unit: 'ms'` on its `error` evaluation. Use the copy in two new tests. The existing tests keep using the suite without a unit, and their expectations don't change.
  - `prepareResults` with `hasBaseline: true` and two rows:
    - Measure `1e-9` with baseline measure `2` shows `1e-9 ms` and `2 ms`.
    - No measure and no baseline shows `''` and `''`.
  - `prepareComparison` from measure `3` to `0` shows `3 ms`, `0 ms`, and `colors.green('-3 ms')`.

Verify:

- Run `direnv exec . just test workspace/tons-of-tests/src/internal/summarize.spec.ts` from the repository root.
- Expected: all tests pass.

## Task 5: Add a LEGEND table under the STATS tables

Files: `workspace/tons-of-tests/src/internal/stats.ts`, `workspace/tons-of-tests/src/internal/stats.spec.ts`
Depends on: Task 3

- Add a private `showLegend`. Append its output to `showStats`, `showRunStats`, and `showDiffStats`.
  - It shows one row for each evaluation or aggregate that has a description.
  - On evaluation rows, the aggregate cell is empty.
  - Rows follow the declared order: each evaluation's row, then the rows of its aggregates.
  - It returns `''` when nothing has a description, so reports without descriptions don't change.
  - `showRunStats` passes the evaluations of every run that has stats. Every run's stats come from the current suite, so runs share the same descriptions. The map has one key per evaluation and per aggregate, so each row appears once. `Map.set` on an existing key keeps the key's first position.
  - `showDiffStats` passes `to`.

```ts
const showLegend = (
    displayConfig: Partial<DisplayConfig> | undefined,
    stats: ReadonlyArray<EvaluationStats>,
): string => {
    const rows = new Map<string, string[]>();
    for (const {evaluation, description, aggregates} of stats) {
        if (description !== undefined)
            rows.set(JSON.stringify([evaluation]), [evaluation, '', description]);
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
```

- Update the doc comments on `showStats`, `showRunStats`, and `showDiffStats` to mention the LEGEND table.
- The CLI prints these strings unchanged, so `tons-of-tests-cli` needs no change.

Tests:

- `stats.spec.ts`: an `it.each` test over `Show.stats` and `Show.diffStats` uses two evaluations.
  - One evaluation has a description and an aggregate with a description. The other has neither.
  - Expected LEGEND rows: the described evaluation with an empty aggregate cell, then its described aggregate.
  - This catches missing rows, wrong order, and rows for items without a description.
- `stats.spec.ts`: `Show.runStats` with two runs of the same described evaluation shows each LEGEND row once. This catches rows repeated across runs.
- The first test in `stats.spec.ts` compares the whole `Show.runStats` output for a suite without descriptions. It already proves that no LEGEND table appears when nothing has a description.

Verify:

- Run `direnv exec . just test workspace/tons-of-tests/src/internal/stats.spec.ts` from the repository root.
- Expected: all tests pass.

## Task 6: Run all checks

Depends on: Tasks 1–5

Verify:

- Run `direnv exec . just check-fix`, then `direnv exec . just check` from the repository root.
- Expected: no lint or format errors.
- Run `direnv exec . just typecheck` from the repository root.
- Expected: no type errors, including in `tons-of-tests-cli` and `examples`.
- Run `direnv exec . just test` from the repository root.
- Expected: all tests pass.
