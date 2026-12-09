import {Classify} from '@creative-introvert/tons-of-tests';
import * as CLI from '@creative-introvert/tons-of-tests-cli';
import {Effect, Schema} from 'effect';

import {createMapToDomain} from '../lib/math.js';
import {createTestCases} from './create-obesity-tests.js';

const classify = Classify.makeClassify<number, number>({
    isEqual: (a, b) => a === b,
});
const mapCAECToObesity = createMapToDomain({min: 0, max: 3}, {min: 0, max: 6});

const predictObesity = ({eatBetweenMeals}: {eatBetweenMeals: number}) =>
    // Dumb approximation by loosely mapping between the domain.
    Effect.succeed(mapCAECToObesity(eatBetweenMeals) + 2);

CLI.run(
    {
        testSuite: {
            schemas: {
                testCase: {
                    input: Schema.Struct({
                        eatBetweenMeals: Schema.Int,
                        i: Schema.Int,
                    }),
                    expected: Schema.Finite,
                },
            },
            evaluations: {
                obesityLevel: {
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
            name: 'with-cli-complex',
            testCases: await createTestCases(),
            program: predictObesity,
        },
        snapshotPath: 'with-cli-simple.db',
        concurrency: 1,
    },
    process.argv,
);
