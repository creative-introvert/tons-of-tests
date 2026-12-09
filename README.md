# tots (tons-of-tests)

A test runner for functions that are sometimes wrong: search, autocomplete, LLM
calls, ML models. You don't get pass or fail. You get labels, measures, and
numbers like precision or median error. Then you compare them across changes.

Use it for:

- Large suites of input/expected pairs.
- Functions where 100% accuracy is not the goal.

Don't use it for small example-based tests or tests that need mocks. Use Vitest
or Jest for those.

> [!WARNING]
> tots is pre-release. Expect breaking changes. Old databases are not migrated.
> After an upgrade, point `snapshotPath` at a new file.

## Install

You need Node.js 24 or newer and Effect 4.

```sh
pnpm add @creative-introvert/tons-of-tests @creative-introvert/tons-of-tests-cli effect
```

tots is a library, not a runtime. You write a script and run it with any
TypeScript runner, such as `tsx`.

## A first suite

```ts
// my-suite.ts
import {Classify} from '@creative-introvert/tons-of-tests';
import * as CLI from '@creative-introvert/tons-of-tests-cli';
import {Effect, Schema} from 'effect';

const myFunction = (input: number) => Promise.resolve(input * 1.7);

// Returns TP, FP, FN, or TN for one output.
const classify = Classify.makeClassify<number, number>({
    isEqual: (a, b) => Math.abs(b - a) <= 0.4,
});

CLI.run({
    snapshotPath: 'my-suite.db',
    testSuite: {
        name: 'my-suite',
        testCases: [
            {input: 1, expected: 2},
            {input: 2, expected: 3},
            {input: 3, expected: 5, tags: ['edge']},
        ],
        program: (input: number) => Effect.promise(() => myFunction(input)),
        schemas: {
            testCase: {input: Schema.Finite, expected: Schema.Finite},
        },
        evaluations: {
            result: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: output,
                        expected,
                        label: classify(output, expected),
                    }),
                aggregates: [Classify.precision(), Classify.recall()],
            },
        },
    },
});
```

```sh
pnpm tsx my-suite.ts summarize
```

The parts:

| Field         | What it is                                                                       |
| ------------- | -------------------------------------------------------------------------------- |
| `testCases`   | An array or an Effect `Stream` of `{input, expected, tags?}`.                    |
| `program`     | The function under test. Returns an `Effect`.                                    |
| `schemas`     | Codecs for input and expected. tots uses them to hash and store values.          |
| `evaluations` | Named checks. Each one runs on every output and returns one labeled result.      |
| `aggregates`  | Numbers computed over all results of one evaluation, such as precision or a p95. |

## Measures

`evaluate` can also return a `measure`. A measure is any number for one result,
such as an error, a distance, a latency, or a cost. Set `valence` so tots knows
whether a higher measure is better.

```ts
import {Classify, Measure, Valence} from '@creative-introvert/tons-of-tests';

evaluations: {
    ageError: {
        schemas: {actual: Schema.Finite, expected: Schema.Finite},
        valence: Valence.NEGATIVE, // a higher measure is worse
        evaluate: (output, expected) =>
            Effect.succeed({
                actual: output.age,
                expected: expected.age,
                label: Math.abs(output.age - expected.age) <= 2 ? 'TP' : 'FP',
                measure: Math.abs(output.age - expected.age),
            }),
        aggregates: [
            Measure.median(),
            Measure.percentile({p: 95}),
            Classify.precision(),
        ],
    },
},
```

```text
┌──────────────┬───────┬────────┬──────┬───────────┐
│ evaluation   │ cases │ median │ p95  │ precision │
├──────────────┼───────┼────────┼──────┼───────────┤
│ ageError     │ 3     │ 2      │ 2.90 │ 0.67      │
└──────────────┴───────┴────────┴──────┴───────────┘
```

Built-in aggregates:

| Aggregate                                         | Value                              |
| ------------------------------------------------- | ---------------------------------- |
| `Classify.precision()`, `Classify.recall()`       | From `TP`, `FP`, and `FN` labels.  |
| `Measure.mean()`, `.min()`, `.max()`              | Over results that have a measure.  |
| `Measure.median()`, `Measure.percentile({p: 95})` | Over results that have a measure.  |
| `Measure.count()`                                 | Number of results with a measure.  |
| `Label.count({label})`, `Label.share({label})`    | How many results have this label.  |

Write your own with `Aggregate.make`:

```ts
import {Aggregate} from '@creative-introvert/tons-of-tests';
import {Option} from 'effect';

const rootMeanSquare = Aggregate.make({
    name: 'rms',
    initial: () => ({sumSq: 0, n: 0}),
    step: (s, {measure}) =>
        measure === undefined ? s : {sumSq: s.sumSq + measure ** 2, n: s.n + 1},
    finish: ({sumSq, n}) =>
        n === 0 ? Option.none() : Option.some(Math.sqrt(sumSq / n)),
});
```

## Custom labels

A label can be any short string. Precision and recall ignore labels other than
`TP`, `FP`, and `FN`. Use `Label.count` or `Label.share` to track your own.

```ts
evaluate: (output, expected) =>
    Effect.succeed({
        actual: output,
        expected,
        label: output._tag === 'Timeout' ? 'timeout' : classify(output.value, expected),
    }),
aggregates: [
    Classify.precision(),
    Label.share({label: 'timeout', valence: Valence.NEGATIVE}),
],
```

## Several checks per case

The program runs once per case. Each evaluation picks its part of the output.
Every evaluation gets its own result row and its own aggregates.

```ts
evaluations: {
    budget: evaluateField('budget'),
    authority: evaluateField('authority'),
    timeline: evaluateField('timeline'),
},
```

See [multiple-results.ts](./workspace/examples/src/with-cli/multiple-results.ts).

## Compare programs

Use `variants` instead of `program` to run the same cases against several
programs:

```ts
variants: {
    A: {program: (input: number) => Effect.succeed(input * 2)},
    B: {program: (input: number) => Effect.succeed(input + 2)},
},
```

Commands run all variants by default. Add `--variant A` to pick one.

## CLI

The usual loop:

```sh
pnpm tsx my-suite.ts summarize   # run and show results
pnpm tsx my-suite.ts commit      # save the last run as the baseline
# ...change your program...
pnpm tsx my-suite.ts diff        # run again and compare with the baseline
```

| Command     | What it does                                                    |
| ----------- | --------------------------------------------------------------- |
| `summarize` | Runs the suite and shows every result plus the aggregates.      |
| `stats`     | Runs the suite and shows only the aggregates.                   |
| `diff`      | Runs the suite and shows what changed since the baseline.       |
| `commit`    | Saves the last run as the baseline. Does not run anything.      |
| `runs`      | Lists snapshots.                                                |

Common flags:

```sh
# Reuse the last complete run instead of calling the program again.
pnpm tsx my-suite.ts summarize --cached

# Filter what you see. Filters never change what is saved.
pnpm tsx my-suite.ts summarize --evaluations ageError --labels FP,FN --tags retired

# Fail CI when anything changed.
pnpm tsx my-suite.ts diff --exit-on-diff

# Compare two snapshots without running the program.
pnpm tsx my-suite.ts diff --from run:3 --to run:7
```

Run any command with `--help` to see all flags.

## Use it from Effect

`CLI.run` only works when your program needs no Effect services. If it does,
use `CLI.effect` and provide them yourself:

```ts
CLI.effect({testSuite, snapshotPath: 'my-suite.db'}).pipe(
    Effect.provide(MyServiceLive),
    NodeRuntime.runMain,
);
```

With `CLI.effect`, `diff --exit-on-diff` fails with a `DiffNonEmpty` error
instead of setting the exit code.

## Examples

Runnable examples are in [workspace/examples/src/with-cli](./workspace/examples/src/with-cli).
[estimate-person.ts](./workspace/examples/src/with-cli/estimate-person.ts)
shows most features in one file.

```sh
direnv exec . pnpm exec tsx workspace/examples/src/with-cli/estimate-person.ts summarize
```

## Why no runtime?

Jest and Vitest find your files, compile them, and call your code. That means
they must handle every TypeScript setup, module system, and build tool.

tots is a library. You import it, write a script, and run that script with the
tools you already use. You write a bit more code, and you get full control.

## Development

```sh
direnv exec . pnpm install --frozen-lockfile
direnv exec . just            # list commands
direnv exec . just check-fix  # lint and format
direnv exec . just verify     # check, typecheck, test, and build
```
