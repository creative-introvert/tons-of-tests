import {Classify} from '@creative-introvert/tons-of-tests';
import * as CLI from '@creative-introvert/tons-of-tests-cli';
import {NodeRuntime} from '@effect/platform-node';
import {Context, Effect, Layer, Schema} from 'effect';

// A tiny service the program depends on. The CLI never knows about it —
// the caller is responsible for providing it before handing the Effect to
// a runtime.
class Scale extends Context.Service<Scale, {readonly factor: number}>()(
    'Scale',
) {}

const ScaleLive = Layer.succeed(Scale, {factor: 1.7});
const classify = Classify.makeClassify<number, number>({
    isEqual: (a, b) => Math.abs(b - a) <= 0.4,
});

const myFunction = (input: number) =>
    Effect.gen(function* () {
        const {factor} = yield* Scale;
        return input * factor;
    });

CLI.effect(
    {
        testSuite: {
            schemas: {
                testCase: {input: Schema.Finite, expected: Schema.Finite},
            },
            name: 'with-cli-simple-effect',
            testCases: [
                {input: 0, expected: 0},
                {input: 1, expected: 2},
                {input: 2, expected: 3},
                {input: 3, expected: 4},
                {input: 4, expected: 5},
            ],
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
            program: myFunction,
        },
        snapshotPath: 'with-cli-simple.db',
        concurrency: 1,
    },
    // Args can be provided in memory to drive the CLI.
    // If not provided, falls back to `process.argv`.
    ['binary', 'filepath', 'summarize'],
).pipe(Effect.provide(ScaleLive), NodeRuntime.runMain);
