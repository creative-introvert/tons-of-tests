Before revising, follow skill: ts-plan and get user approval. Delete this plan after implementation.

# Plan: Rename domain terms

## Goal

- Give each concept one name. Use that name in the code, the stored data, the CLI output, the examples, and `README.md`.
- Today, several names in the public API, the stored data, and the CLI output are unclear:
  - Some words mean two things. `result` names a whole result and also one field inside it. "Summary" names both the table of result rows and the aggregate values.
  - Some concepts have several names. The older side of a comparison is called "baseline", "previous", `₋₁`, "from", and "before".
  - Some names suggest the wrong thing. `score` suggests a rating where higher is better, but the value can be any number, such as an error, a latency, or a price difference.
- This is a breaking change. The packages are release candidates, so we add no compatibility code.

## Scope Of Every Task

- Apply each rename everywhere it appears:
  - `workspace/tons-of-tests/src` and `workspace/tons-of-tests-cli/src`, including JSDoc, CLI help text, error messages, and tests.
  - `workspace/examples/src`.
  - `README.md`.
- Variables named `result` that hold a whole result keep their name.
- Update existing tests to the new names. Do not add new tests.

## Out Of Scope

- Changesets and `CHANGELOG.md` files. The user manages releases.
- Migrating old snapshot and cache files. After Task 1, they fail with `RepositoryFormatError`.
- These names stay: `Valence`, the `summarize` command, `Show.prepareComparison`, `TestResultComparison`, `Test.compareRuns`, and `EvaluationStats.cases` (named `EvaluationSummary.cases` before Task 5).

## Task 1: Bump the store format

Files: `workspace/tons-of-tests/src/internal/test-repository-schema.ts`, `workspace/tons-of-tests/src/internal/Test.repository.sqlite.spec.ts`

- Change the format markers:

  ```ts
  const format = {cache: 1414480725, snapshot: 1414480726};
  ```

  Later tasks rename stored columns. With new markers, files written before this change fail with `RepositoryFormatError` instead of being read incorrectly.

- In the test "rejects an incompatible snapshot without changing it and recreates an old cache", use the markers that this change replaces: `1414480724` for the snapshot and `1414480723` for the cache. Update the test's comment to say these are the markers from before the domain-term renames.

## Task 2: Rename `score` to `measure`

- `EvaluationResult.score` → `measure`. `TestResult.score` → `measure`.
- Module `Score` → `Measure`. Rename `Score.ts` → `Measure.ts` and `Score.spec.ts` → `Measure.spec.ts`, and update the export in `index.ts`.
- Change the default aggregate name of `Measure.count()` from `scored` to `count`. Reports show it as the stats column header.
- Stored column `score` → `measure` in the `test-results` table.
- `TestValueError.field` value `'evaluation.score'` → `'evaluation.measure'`.
- Rename internal names to match, for example `showScore` → `showMeasure`, `decodeScore` → `decodeMeasure`, and `valences.score` → `valences.measure`.
- Rename `workspace/examples/src/with-cli/numeric-scoring.ts` → `estimate-person.ts` to match the suite it defines. Update the README link and command that point to it.
- In the README, rename the "Scores" section to "Measures". Describe a measure as any number an evaluation returns for one result, such as an error, a distance, a latency, or a cost.
- Keep `score` in `workspace/tons-of-tests-cli/src/saved-report.spec.ts`. There it is a field in the test's own input data.

## Task 3: Rename the `result` field to `actual`

Depends on: Task 2

- `EvaluationResult.result` → `actual`. `TestResult.result` → `actual`.
- Evaluation schemas `{result, expected}` → `{actual, expected}`, in `Evaluation.schemas` and in the `EvaluationSchemas` that `TestResultSchemas` uses.
- `ResultOf<V>` → `ActualOf<V>`.
- Stored column `result` → `actual` in the `test-results` table.
- `TestValueError.field` value `'evaluation.result'` → `'evaluation.actual'`.
- The type names `EvaluationResult` and `TestResult` stay. "Result" now means only the whole record.

After Tasks 2 and 3, `EvaluationResult` looks like this:

```ts
export type EvaluationResult<A, B> = {
    readonly actual: A;
    readonly expected: B;
    readonly label: Label;
    readonly measure?: number | undefined;
};
```

## Task 4: Rename `Classify` names

Depends on: Task 3

- `Classify.values` → `Classify.confusionLabels`.
- `makeClassify` option `isOutputNil` → `isActualNil`.
- Parameters named `output` in `makeClassify` and in the `Classify` type → `actual`.

## Task 5: Separate "results" from "stats"

- "Results" means the table with one row per result. "Stats" means the aggregate values per evaluation.
- `Show.prepareSummary` → `Show.prepareResults`.
- `EvaluationSummary` → `EvaluationStats`.
- `Show.RunSummary` → `Show.RunStats`. Its field `summary` → `stats`.
- `Show.runSummaries` → `Show.runStats`. Internal `showRunSummaries` → `showRunStats`.
- `Test.summarizeRun` → `Test.computeRunStats`.
- `Test.makeRunAggregation` → `Test.makeRunStats`.
- CLI: `selectSummaries` → `selectStats`, `summarizeRuns` → `collectRunStats`.

## Task 6: Use "baseline" and `from`/`to`

Depends on: Task 5

- "Baseline" is the snapshot that a run is compared against. `from` and `to` are the two sides of any comparison.
- `Show.prepareResults` rows `{testResult, previousTestResult}` → `{result, baselineResult}`. Option `hasPrevious` → `hasBaseline`.
- `Show.diffStats({before, after})` → `Show.diffStats({from, to})`.
- CLI report fields `before` and `after` in `test-run.ts` → `fromStats` and `toStats`.
- Internal variables named `previous` → `baseline`.
- In the `Valence` doc: `sign(after - before) * valence` → `sign(to - from) * valence`.

## Task 7: Use "snapshot", "cached run", and "removed"

Depends on: Task 5

- In docs, help text, messages, and comments:
  - "saved run", "committed snapshot", and "committed run" → "snapshot".
  - "cached attempt" and "attempt" → "cached run".
- The `runs` command output header `Saved runs for <suite>` → `Snapshots of <suite>`.
- `Show.RunStats.retired` → `removed`. Status text `retired` → `removed`.
- Keep the `retired` tag in the example suite and in the README's `--tags retired` example. There it is a test-case tag.

## Task 8: Rename suite name fields to `suite`

Depends on: Task 5

- `TestRun.name` → `suite`. `Show.RunStats.name` → `suite`.
- Stored column `name` → `suite` in the `test-runs` and `test-baselines` tables and their indexes.
- New `TestRepositoryShape` inputs: `withTestRun({suite, variant})`, `getLatestTestRun({suite, variant})`, `getBaselineTestRun({suite, variant})`, `listTestRuns({suite, variant?, before?, limit})`, `listVariantBaselines(suite)`.
- Error fields: `testSuiteName` → `suite`, `testRunId` → `runId`, `foundTestSuiteName` → `foundSuite`.
- CLI `resolveRun(name, reference)` → `resolveRun(suite, reference)`.
- `TestSuite.name` stays.

## Task 9: Rename `dbPath` to `snapshotPath`

- CLI config `dbPath` → `snapshotPath`.
- `TestRepository.layer({dbPath, cachePath, snapshotIdentity})` → `TestRepository.layer({snapshotPath, cachePath, snapshotIdentity})`.
- CLI error details and next steps that name `dbPath` → `snapshotPath`.
- In the README, rename `dbPath` in the pre-release warning, the first-suite sample, and the `CLI.effect` sample.

## Task 10: Rename `hashTestCase` and `ordering`

- `TestResult.hashTestCase` → `caseHash`.
- `TestResult.ordering` → `caseIndex`. It stays zero-based. `caseNumber` in errors stays one-based.
- Stored columns `hashTestCase` → `caseHash`, `ordering` → `caseIndex`, and `evaluationOrdering` → `evaluationIndex`, with their indexes.
- Log annotations `hashTestCase` → `caseHash`.

## Task 11: Rename `Test.all` to `Test.execute`

- `Test.all` → `Test.execute`. Internal helper `executeAll` → `executeSuite`.
- Update docs that mention `Test.all`, for example on `TestSuite` and `TestVariantRequired`.

## Task 12: Update report titles and column headers

Files: `workspace/tons-of-tests/src/internal/summarize.ts`, `workspace/tons-of-tests/src/internal/stats.ts`, and the tests that compare report output

Depends on: Tasks 2, 3, 6, 7

Change these titles and headers:

| Table | Before | After |
| --- | --- | --- |
| Result rows in `summarize` output | title `SUMMARY` | title `RESULTS` |
| | `score`, `diff result` | `measure`, `diff actual` |
| | `label₋₁`, `score₋₁`, `diff result₋₁` | `baseline label`, `baseline measure`, `baseline diff actual` |
| Result rows in `diff` output | title `COMPARISON` | title `RESULTS` |
| | `from score`, `from result`, `to score`, `Δ score`, `to result` | `from measure`, `from actual`, `to measure`, `Δ measure`, `to actual` |
| Stats in `stats` output | title `RUN STATISTICS` | title `STATS` |
| | status `retired` | status `removed` |
| Stats in `diff` output | title `DIFF` | title `STATS` |
| | `before`, `after` | `from`, `to` |

Tests:

- Update the expected output in `internal/stats.spec.ts`, `internal/summarize.spec.ts`, and the CLI specs that compare report text. Column widths follow header lengths, so redraw the expected borders too.

## Task 13: Verify the change

Depends on: all tasks

Verify:

- Run `direnv exec . just check-fix` from the repository root. Expected: exit code 0.
- Run `direnv exec . just verify` from the repository root. Expected: lint, typecheck, tests, and build all pass.
- Search for old names from the repository root:

  ```sh
  rg -n -i -w \
    -e score -e scores -e scored -e numeric-scoring \
    -e 'Test\.all' -e executeAll \
    -e hashTestCase -e ordering -e evaluationOrdering \
    -e dbPath -e testSuiteName -e testRunId -e foundTestSuiteName -e retired \
    -e EvaluationSummary -e RunSummary -e summarizeRun -e summarizeRuns \
    -e runSummaries -e showRunSummaries -e selectSummaries -e prepareSummary \
    -e makeRunAggregation -e previousTestResult -e hasPrevious \
    -e isOutputNil -e ResultOf \
    --glob '!**/CHANGELOG.md' --glob '!**/lib/**' \
    workspace/*/src README.md
  ```

  Expected: matches only in `saved-report.spec.ts` (test data) and the `retired` tags in `estimate-person.ts` and the README.
- Run `direnv exec . pnpm exec tsx workspace/examples/src/with-cli/estimate-person.ts summarize` from the repository root. Expected: a `RESULTS` table with `measure` and `diff actual` columns, then a `STATS` table with a `count` column.
