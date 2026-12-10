# @creative-introvert/tons-of-tests

## 3.0.0-rc.9

### Minor Changes

- Feat: --group-by

## 3.0.0-rc.8

### Minor Changes

- Feat: Units, Legend.

## 3.0.0-rc.7

### Minor Changes

- Refactor: Rename domain names.

## 3.0.0-rc.6

### Minor Changes

- Feat: Numeric scores, better errors.

## 3.0.0-rc.5

### Minor Changes

- Feat: Stats by key.

## 3.0.0-rc.4

### Patch Changes

- Chore: Update effect.

## 3.0.0-rc.3

### Patch Changes

- Feat: Custom labels.

## 3.0.0-rc.2

### Patch Changes

- 06f237c: Chore: Update dependencies.

## 3.0.0-rc.1

### Major Changes

- Feat: Separate run cache from snapshots.

## 3.0.0-rc.0

### Major Changes

- 76843f9: Feat: Variants.
- 9d53a97: Feat!: Simplify APIs.
- 679c5b0: Feat: require schemas for test value serialization.

## 2.1.0

### Minor Changes

- Feat!: Multiple results per test case.

## 2.0.0

### Major Changes

- b758693: Migrate to Effect 4 and require Node.js 24 or newer. Use the built-in SQLite
  driver while keeping existing database files and test hashes compatible.
  Cached-value schemas now use `Schema.Codec`; repository decode errors carry
  `Schema.SchemaError`. `TestRunNotCreated` uses `testSuiteName` for the suite
  name. CLI configuration is passed directly without an `AppConfig` service.

## 1.2.0

### Minor Changes

- Feat: testCases can be a Stream

## 1.1.1

### Patch Changes

- Feat: More subtle cli coloring.

## 1.1.0

### Minor Changes

- Feat: Expose CLI.effect

## 1.0.0

### Major Changes

- Refactor!: Everything.

## 0.9.1

### Patch Changes

- Chore: Update Deps.

## 0.9.0

### Minor Changes

- Feat: fix long-standing bug, biome, etc

  feat:

  - update dependencies, including effect
  - makeClassify takes a record instead of position args
    technically, this is a breaking change, but I doubt anyone is
    actually using this arg
  - remove the subscript "0" from cli labels, results, it was confusing

  fix:

  - longstanding issue where test runs would get "corrupted"
    the underlying issue was complicated: (1) summarize kept writing new
    test results to the current test run, without purging prior results,
    (2) commit would commit even without test results in the current
    run, and thus (3) clearing stale test runs would remove the wrong
    stuff

### Patch Changes

- 7ae1130: Chore: Bump dependencies.

## 0.8.0

### Minor Changes

- 555df78: Feat: Expose makeClassify and defaultIsNil

## 0.7.2

### Patch Changes

- Chore: Update deps.

## 0.7.1

### Patch Changes

- Docs: Update README.

## 0.7.0

### Minor Changes

- Feat: Always return last test run hash.

## 0.6.0

### Minor Changes

- Feat: Clearer progress.
  Feat: Add previous label column.
  Feat: Show stats in diff.
  Fix: Incorrect stats.

## 0.5.1

### Patch Changes

- 5590533: Chore: Update deps.
- 8ed7ae2: Fix: Remove noisy log.

## 0.5.0

### Minor Changes

- d5a2803: Feat: Total column.
- 9b7ee12: Feat: Show progress.

## 0.4.1

### Patch Changes

- Fix: Properly clear stale runs.

## 0.4.0

### Minor Changes

- Refactor: Rename lib.
