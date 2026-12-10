Before revising, follow skill: ts-plan and get user approval. Delete this plan after implementation.

# Plan: Group STATS rows by case tag

## Goal

- `stats`, `summarize`, and `diff` get a new flag: `--group-by tag` or `--group-by tag-set`.
- Today, STATS shows one row per evaluation, covering all filtered results. Readers can filter by tag (`--tags`, `--all-tags`), but they can't compare tags side by side in one table.
- The two modes:
  - `tag`: one group per tag. A case with tags `enterprise` and `de` counts in both groups, so groups can overlap.
  - `tag-set`: one group per exact set of tags. Each case counts in exactly one group. `['de', 'enterprise']` and `['enterprise', 'de']` are the same set.
  - Both modes add an `(all)` group with every filtered result, and an `(untagged)` group for cases without tags.
- STATS gets a `group` column:
  - It has one row per group per evaluation.
  - `diff` STATS has one row per group per evaluation per aggregate.
  - The column only appears when there is a group other than `(all)`.
- Without `--group-by`, the output doesn't change.
- Filters pick the results first. Grouping then splits them. With `--tags enterprise --group-by tag`, the `de` group holds enterprise cases that also have `de`.
- In `diff`, each side groups by the tags saved with its own run. If a case's tags changed between runs, it moves between groups. Results still pair up between runs by case hash and evaluation; tags are not part of that pairing.

## Out Of Scope

- Grouping RESULTS rows. Each row already shows its tags. In `tag` mode, a case with two tags would show up twice.
- A limit on the number of groups. Task 1 states the cost. The user chooses the mode, and the CLI runs locally.
- `README.md` and `MIGRATION_GUIDE.md`. Repository rules forbid editing them unless the user asks.

## Task 1: Split stats into groups in `makeRunStats` and `computeRunStats`

Files: `workspace/tons-of-tests/src/Test.ts`, `workspace/tons-of-tests/src/internal/Test.ts`, `workspace/tons-of-tests/src/internal/Test.spec.ts`

- Add these public types to `Test.ts`, next to `EvaluationStats`:

```ts
/** The results that one STATS row covers. */
export type ResultGroup =
    | {readonly _tag: 'All'}
    /** Cases without tags. */
    | {readonly _tag: 'Untagged'}
    | {readonly _tag: 'Tag'; readonly tag: string}
    /** Sorted, without duplicates, at least one tag. */
    | {readonly _tag: 'TagSet'; readonly tags: ReadonlyArray<string>};

/**
 * `tag`: one group per tag; a case counts in each of its tags' groups.
 * `tag-set`: one group per exact set of tags; a case counts in one group.
 */
export type GroupBy = 'tag' | 'tag-set';
```

- Add a required `group: ResultGroup` field to `EvaluationStats`. Change its doc to "The stats of one evaluation over one group of results in one run."
  - The list stays flat: one `EvaluationStats` per group per evaluation.
  - Without grouping, the list is the same as today, and every item has `group: {_tag: 'All'}`.
  - Callers that filter by evaluation (`selectStats` in the CLI) keep working.
- `makeRunStats(suite, options?: {readonly groupBy?: GroupBy | undefined})`:
  - Build the setup for each evaluation once: valence, description, and `format` with the unit already applied. Each group only calls `aggregate.start()` to get its own fold state.
  - Create the `All` group up front, so an evaluation without results still gets `cases: 0`.
  - Create every other group when its first result arrives. Keep groups in a `Map` keyed by `JSON.stringify(group)`, so they stay in the order they first appeared.
  - Each group lists every evaluation of the suite in declared order.
  - `finish()` returns `All` first, then the other groups in the order they first appeared. Within each group, evaluations come in declared order. STATS already orders evaluations and aggregates this way.
  - A result that names an unknown evaluation still throws the existing error.

```ts
// Groups of one result, besides `All`. Duplicate tags count once.
const groupsOf = (
    tags: ReadonlyArray<string>,
    groupBy: GroupBy,
): ReadonlyArray<ResultGroup> => {
    if (tags.length === 0) return [{_tag: 'Untagged'}];
    const unique = [...new Set(tags)];
    return groupBy === 'tag'
        ? unique.map(tag => ({_tag: 'Tag', tag}))
        : [{_tag: 'TagSet', tags: unique.toSorted()}];
};

// in `add`
step(all, result);
if (groupBy === undefined) return;
for (const group of groupsOf(result.tags, groupBy)) {
    const key = JSON.stringify(group);
    let target = groups.get(key);
    if (target === undefined) {
        target = startGroup(group);
        groups.set(key, target);
    }
    step(target, result);
}
```

- `computeRunStats` accepts `groupBy?: GroupBy | undefined` and passes it to `makeRunStats`. It still reads the run once as a stream and doesn't keep results.
- Cost limits:
  - Groups: `tag` makes at most (distinct tags + 2) groups. `tag-set` makes at most (distinct tag sets + 2) groups, and never more than cases + 1.
  - Fixed memory: one fold state per group per aggregate per evaluation.
  - Folds that keep every measure, such as `Measure.percentile` and `Measure.median`, store each measure once per group it falls into:
    - `tag` mode: (1 + number of tags on the case) times.
    - `tag-set` mode: 2 times.
    - No grouping: once.
  - Time per result: one fold step per group it falls into, plus a few small allocations for group keys. This is small next to decoding each stored result.
- Update the docs on `makeRunStats` and `computeRunStats` in `Test.ts`. Describe `groupBy`, the group order, the group-count limits, and the memory use of folds that keep every measure.

Tests (`internal/Test.spec.ts`, next to the existing `computeRunStats` tests):

- Add one `it.effect.each` over `groupBy`: `undefined`, `'tag'`, `'tag-set'`.
  - Call `Test.makeRunStats` on one evaluation with `Measure.mean()`.
  - Add these results.
  - Compare `[{group, cases, mean}]` with `toEqual`.

| case | tags | measure |
| --- | --- | --- |
| 1 | `['enterprise', 'de']` | 1 |
| 2 | `['de', 'enterprise']` | 3 |
| 3 | `['smb', 'de', 'de']` | 5 |
| 4 | `[]` | 7 |

- Expected groups in order, as cases / mean:
  - `undefined`: `All` 4 / 4.
  - `'tag'`: `All` 4 / 4, `Tag enterprise` 2 / 2, `Tag de` 3 / 3, `Tag smb` 1 / 5, `Untagged` 1 / 7.
  - `'tag-set'`: `All` 4 / 4, `TagSet [de, enterprise]` 2 / 2, `TagSet [de, smb]` 1 / 5, `Untagged` 1 / 7.
- This catches:
  - A duplicate tag counted twice.
  - Set keys that depend on tag order.
  - Groups that share fold state.
  - A missing `Untagged` group.
  - Grouping that changes `All`.
  - The wrong group order.

Verify:

- Run `direnv exec . just test workspace/tons-of-tests/src/internal/Test.spec.ts` from the repository root.
- Expected: all tests pass. Vitest doesn't type-check, so the `EvaluationStats` literals in `internal/stats.spec.ts` that lack `group` don't block this. Task 2 fixes them and runs the typecheck.

## Task 2: Show groups in the STATS tables

Files: `workspace/tons-of-tests/src/internal/stats.ts`, `workspace/tons-of-tests/src/internal/stats.spec.ts`
Depends on: Task 1

- Add a private `showGroup(group: ResultGroup): string`:
  - `All` → `(all)`.
  - `Untagged` → `(untagged)`.
  - `Tag` → the tag.
  - `TagSet` → the tags joined with `,`, such as `de,enterprise`. `--all-tags` takes the same syntax.
  - The parentheses mark rows that aren't a tag.
- Show the `group` column only when some stats have a group other than `All`. Each function decides this by looking at all of its stats.
  - `showStats`: columns `group`, `evaluation`, `cases`, then aggregates. One row per item, in list order.
  - `showRunStats`: put `group` after `status`. A variant without a baseline shows `-` in `group`.
  - `showDiffStats`: columns `group`, `evaluation`, `aggregate`, `from`, `to`, `Δ`.
- `showDiffStats` matches each `to` item with the `from` item that has the same group and evaluation:
  - Build a `Map` from `JSON.stringify([group, evaluation])` to the `from` item once. Today the code calls `find` for each row, which becomes quadratic with many groups.
  - Rows follow `to` order. Groups found only in `from` come after, in `from` order, with `to` and `Δ` shown as `-`. `Test.compareRuns` orders rows the same way.
  - Rows from groups found only in `from` use the `from` aggregate's `format` and valence.
- `aggregateNames` and `showLegend` need no change. They already take a flat `EvaluationStats` list and keep each name once.
- Update the docs on `showStats`, `showRunStats`, and `showDiffStats`. Describe the `group` column and the rows for groups found only in `from`.

Tests (`internal/stats.spec.ts`):

- Add `group: {_tag: 'All'}` to the existing `EvaluationStats` literals. Their expected output stays the same. This proves the default tables have no `group` column.
- `Show.stats` with groups `All`, `Tag de`, `TagSet [de, enterprise]`, and `Untagged` shows the `group` cells `(all)`, `de`, `de,enterprise`, and `(untagged)` in that order. This catches wrong labels and reordered rows.
- `Show.diffStats` with `to` groups `[All, Tag new]` and `from` groups `[All, Tag old]` shows these rows:
  - `(all)` with both sides and `Δ`.
  - `new` with `from` and `Δ` shown as `-`.
  - `old` with `to` and `Δ` shown as `-`, last.
  - This catches matching across the wrong groups and dropped groups that exist only in `from`.
- Add an `it.each` over `Show.runStats`, with and without a non-`All` group. Check whether the header has `group`. This catches a `group` column that appears by default or goes missing.

Verify:

- Run `direnv exec . just typecheck` from the repository root.
- Expected: no errors.
- Run `direnv exec . just test workspace/tons-of-tests` from the repository root.
- Expected: all tests pass.

## Task 3: Add `--group-by` to `stats`, `summarize`, and `diff`

Files: `workspace/tons-of-tests-cli/src/common.ts`, `workspace/tons-of-tests-cli/src/stats.ts`, `workspace/tons-of-tests-cli/src/test-run.ts`, `workspace/tons-of-tests-cli/src/summarize.ts`, `workspace/tons-of-tests-cli/src/diff.ts`, `workspace/tons-of-tests-cli/src/stats.spec.ts`, `workspace/tons-of-tests-cli/src/diff.spec.ts`, `workspace/examples/src/with-cli/variants.ts`
Depends on: Task 2

- Add the flag to `common.ts`:

```ts
export const groupBy = Flag.Literals('group-by', ['tag', 'tag-set']).pipe(
    Flag.optional,
    Flag.withDescription(
        'Split STATS rows by case tag and add (all) and (untagged) rows. tag: one row per tag; a case with several tags counts in each. tag-set: one row per exact set of tags. Filters apply first. RESULTS rows are not grouped.',
    ),
);
```

- Pass `groupBy?: PT.Test.GroupBy | undefined` through the report functions. Each command handler destructures `groupBy` and passes `Option.getOrUndefined(groupBy)`, the same way the handlers already pass `variant`.
  - `stats.ts`: add `groupBy` to the command flags. `collectRunStats` passes it to `PT.Test.computeRunStats`.
  - `test-run.ts`: `prepareRunReport`, `prepareSavedReport`, and `prepareReport` accept `groupBy`. `prepareRunReport` passes it to `PT.Test.makeRunStats` for `to`, and to `PT.Test.computeRunStats` for `from`.
  - `summarize.ts` and `diff.ts`: add `groupBy` to the command flags and pass it to `prepareReport` or `prepareSavedReport`. `summarize` spreads `options` today, so take `groupBy` out of `options` first.
  - Keep `groupBy` out of `ResultFilters`. It doesn't pick results.
- In `variants.ts`, add this usage line to the top comment, after the `--tags small` line. The example's cases already have the tags `small` and `large`.

```text
direnv exec . pnpm exec tsx workspace/examples/src/with-cli/variants.ts stats --cached --group-by tag
```

Tests:

- `stats.spec.ts`:
  - Give cases the tags `['enterprise', 'de']`, `['smb', 'de']`, and `['enterprise']`.
  - Call `collectRunStats` with `orTags: Option.some(['enterprise'])` and `groupBy: 'tag'`.
  - Expect the groups `All` 2, `Tag enterprise` 2, `Tag de` 1, and no `Tag smb` group.
  - This catches grouping that runs before the filters.
- `diff.spec.ts`: follow the setup of the test "matches prior results before filtering labels and fails to read a baseline with a removed evaluation". It commits a baseline with `_commit`, changes the suite, and calls `prepareReport` with `mode: 'diff'`.
  - Commit a baseline whose case has tags `['old']`.
  - Change the suite's case tags to `['new']`. Call `prepareReport` with `mode: 'diff'` and `groupBy: 'tag'`.
  - Expect `toStats` groups `[All, Tag new]` and `fromStats` groups `[All, Tag old]`.
  - This catches a `from` side grouped by the `to` side's tags, and a `groupBy` that never reaches the `from` stats.

Verify:

- Run `direnv exec . just check-fix`, then `direnv exec . just check` from the repository root.
- Expected: no lint or format errors.
- Run `direnv exec . just typecheck` from the repository root.
- Expected: no errors.
- Run `direnv exec . just test` from the repository root.
- Expected: all tests pass.
- Run `direnv exec . pnpm exec tsx workspace/examples/src/with-cli/variants.ts stats --cached --group-by tag` from the repository root.
- Expected: STATS has a `group` column with `(all)`, `small`, and `large` rows for each variant.
