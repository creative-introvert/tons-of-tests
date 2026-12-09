import * as t from '@effect/vitest';
import {Option} from 'effect';

import type * as Aggregate from './Aggregate.js';
import * as Measure from './Measure.js';

const run = (
    aggregate: Aggregate.Aggregate,
    measures: ReadonlyArray<number | undefined>,
) => {
    const fold = aggregate.start();
    for (const measure of measures) {
        fold.step({actual: null, expected: null, label: 'TP', measure});
    }
    return {name: aggregate.name, value: fold.finish()};
};

t.describe('measure aggregates', () => {
    t.it.each([
        {
            description: 'median without results',
            aggregate: Measure.median(),
            measures: [],
            expected: {name: 'median', value: Option.none()},
        },
        {
            description: 'median without measures',
            aggregate: Measure.median(),
            measures: [undefined, undefined],
            expected: {name: 'median', value: Option.none()},
        },
        {
            // Sorting as text would give 2.
            description:
                'median of an odd count sorts numbers and skips results without a measure',
            aggregate: Measure.median(),
            measures: [10, undefined, 2, 3],
            expected: {name: 'median', value: Option.some(3)},
        },
        {
            description: 'median of extreme measures does not overflow',
            aggregate: Measure.median(),
            measures: [-1e308, 1e308],
            expected: {name: 'median', value: Option.some(0)},
        },
        {
            description: 'median of an even count averages the middle two',
            aggregate: Measure.median({name: 'mid'}),
            measures: [4, 1, undefined, 3, 2],
            expected: {name: 'mid', value: Option.some(2.5)},
        },
        {
            description: 'mean without measures',
            aggregate: Measure.mean(),
            measures: [undefined],
            expected: {name: 'mean', value: Option.none()},
        },
        {
            description: 'mean skips results without a measure',
            aggregate: Measure.mean({name: 'avg'}),
            measures: [1, undefined, 2],
            expected: {name: 'avg', value: Option.some(1.5)},
        },
        {
            description: 'min without measures',
            aggregate: Measure.min(),
            measures: [],
            expected: {name: 'min', value: Option.none()},
        },
        {
            description: 'min skips results without a measure',
            aggregate: Measure.min({name: 'best'}),
            measures: [3, undefined, -1, 2],
            expected: {name: 'best', value: Option.some(-1)},
        },
        {
            description: 'max without measures',
            aggregate: Measure.max(),
            measures: [undefined],
            expected: {name: 'max', value: Option.none()},
        },
        {
            description: 'max skips results without a measure',
            aggregate: Measure.max({name: 'worst'}),
            measures: [-3, undefined, -1, -2],
            expected: {name: 'worst', value: Option.some(-1)},
        },
        {
            description: 'percentile without measures',
            aggregate: Measure.percentile({p: 95}),
            measures: [undefined],
            expected: {name: 'p95', value: Option.none()},
        },
        {
            description: 'percentile interpolates between measures',
            aggregate: Measure.percentile({p: 95}),
            measures: [4, undefined, 2, 1, 3],
            expected: {name: 'p95', value: Option.some(3.85)},
        },
        {
            description: 'percentile at 0 is the smallest measure',
            aggregate: Measure.percentile({p: 0, name: 'floor'}),
            measures: [2, 1, 3],
            expected: {name: 'floor', value: Option.some(1)},
        },
        {
            description: 'percentile at 100 is the largest measure',
            aggregate: Measure.percentile({p: 100, name: 'ceiling'}),
            measures: [2, 10, 3],
            expected: {name: 'ceiling', value: Option.some(10)},
        },
        {
            description: 'count without results',
            aggregate: Measure.count(),
            measures: [],
            expected: {name: 'count', value: Option.some(0)},
        },
        {
            description:
                'count counts a measure of 0 and skips results without a measure',
            aggregate: Measure.count({name: 'n'}),
            measures: [1, undefined, 0],
            expected: {name: 'n', value: Option.some(2)},
        },
    ])('$description', ({aggregate, measures, expected}) => {
        t.expect(run(aggregate, measures)).toStrictEqual(expected);
    });

    t.it.each([-1, 101, Number.NaN])('percentile rejects p = %s', p => {
        t.expect(() => Measure.percentile({p})).toThrow(RangeError);
    });
});
