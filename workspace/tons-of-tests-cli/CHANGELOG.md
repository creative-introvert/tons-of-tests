# @creative-introvert/tons-of-tests-cli

## 3.0.0-rc.9

### Minor Changes

- Feat: --group-by

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.9

## 3.0.0-rc.8

### Minor Changes

- Feat: Units, Legend.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.8

## 3.0.0-rc.7

### Minor Changes

- Refactor: Rename domain names.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.7

## 3.0.0-rc.6

### Minor Changes

- Feat: Numeric scores, better errors.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.6

## 3.0.0-rc.5

### Minor Changes

- Feat: Stats by key.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.5

## 3.0.0-rc.4

### Patch Changes

- Chore: Update effect.
- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.4

## 3.0.0-rc.3

### Patch Changes

- Feat: Custom labels.
- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.3

## 3.0.0-rc.2

### Patch Changes

- 06f237c: Chore: Update dependencies.
- Updated dependencies [06f237c]
  - @creative-introvert/tons-of-tests@3.0.0-rc.2

## 3.0.0-rc.1

### Major Changes

- Feat: Separate run cache from snapshots.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@3.0.0-rc.1

## 3.0.0-rc.0

### Major Changes

- 76843f9: Feat: Variants.
- 9d53a97: Feat!: Simplify APIs.
- 679c5b0: Feat: require schemas for test value serialization.

### Patch Changes

- Updated dependencies [76843f9]
- Updated dependencies [9d53a97]
- Updated dependencies [679c5b0]
  - @creative-introvert/tons-of-tests@3.0.0-rc.0

## 2.1.0

### Minor Changes

- Feat!: Multiple results per test case.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@2.1.0

## 2.0.0

### Major Changes

- b758693: Migrate to Effect 4 and require Node.js 24 or newer. Use the built-in SQLite
  driver while keeping existing database files and test hashes compatible.
  Cached-value schemas now use `Schema.Codec`; repository decode errors carry
  `Schema.SchemaError`. `TestRunNotCreated` uses `testSuiteName` for the suite
  name. CLI configuration is passed directly without an `AppConfig` service.

### Patch Changes

- Updated dependencies [b758693]
  - @creative-introvert/tons-of-tests@2.0.0

## 1.2.0

### Minor Changes

- Feat: testCases can be a Stream

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@1.2.0

## 1.1.1

### Patch Changes

- Feat: More subtle cli coloring.
- Updated dependencies
  - @creative-introvert/tons-of-tests@1.1.1

## 1.1.0

### Minor Changes

- Feat: Expose CLI.effect

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@1.1.0

## 1.0.0

### Major Changes

- Refactor!: Everything.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@1.0.0

## 0.10.1

### Patch Changes

- Chore: Update Deps.
- Updated dependencies
  - @creative-introvert/tons-of-tests@0.9.1

## 0.10.0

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
- Updated dependencies [7ae1130]
- Updated dependencies
  - @creative-introvert/tons-of-tests@0.9.0

## 0.9.3

### Patch Changes

- Updated dependencies [555df78]
  - @creative-introvert/tons-of-tests@0.8.0

## 0.9.2

### Patch Changes

- Chore: Update deps.
- Updated dependencies
  - @creative-introvert/tons-of-tests@0.7.2

## 0.9.1

### Patch Changes

- Docs: Update README.
- Updated dependencies
  - @creative-introvert/tons-of-tests@0.7.1

## 0.9.0

### Minor Changes

- Feat: Always return last test run hash.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@0.7.0

## 0.8.0

### Minor Changes

- Feat: Rework --run as --cached.

## 0.7.0

### Minor Changes

- Feat: Clearer progress.
  Feat: Add previous label column.
  Feat: Show stats in diff.
  Fix: Incorrect stats.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@0.6.0

## 0.6.1

### Patch Changes

- 5590533: Chore: Update deps.
- 8ed7ae2: Fix: Remove noisy log.
- Updated dependencies [5590533]
- Updated dependencies [8ed7ae2]
  - @creative-introvert/tons-of-tests@0.5.1

## 0.6.0

### Minor Changes

- eff0af7: Feat: Show stats even with empty results.

### Patch Changes

- Updated dependencies [d5a2803]
- Updated dependencies [9b7ee12]
  - @creative-introvert/tons-of-tests@0.5.0

## 0.5.1

### Patch Changes

- Fix: Properly clear stale runs.
- Updated dependencies
  - @creative-introvert/tons-of-tests@0.4.1

## 0.5.0

### Minor Changes

- Feat: Filter tags.

## 0.4.1

### Patch Changes

- Feat: Make concurrency optional.

## 0.4.0

### Minor Changes

- Refactor: Rename lib.

### Patch Changes

- Updated dependencies
  - @creative-introvert/tons-of-tests@0.4.0
