import * as t from '@effect/vitest';
import {Option} from 'effect';

import type * as Aggregate from './Aggregate.js';
import * as Score from './Score.js';

const run = (
    aggregate: Aggregate.Aggregate,
    scores: ReadonlyArray<number | undefined>,
) => {
    const fold = aggregate.start();
    for (const score of scores) {
        fold.step({result: null, expected: null, label: 'TP', score});
    }
    return {name: aggregate.name, value: fold.finish()};
};

t.describe('score aggregates', () => {
    t.it.each([
        {
            description: 'median without results',
            aggregate: Score.median(),
            scores: [],
            expected: {name: 'median', value: Option.none()},
        },
        {
            description: 'median without scores',
            aggregate: Score.median(),
            scores: [undefined, undefined],
            expected: {name: 'median', value: Option.none()},
        },
        {
            // Sorting as text would give 2.
            description:
                'median of an odd count sorts numbers and skips unscored results',
            aggregate: Score.median(),
            scores: [10, undefined, 2, 3],
            expected: {name: 'median', value: Option.some(3)},
        },
        {
            description: 'median of extreme scores does not overflow',
            aggregate: Score.median(),
            scores: [-1e308, 1e308],
            expected: {name: 'median', value: Option.some(0)},
        },
        {
            description: 'median of an even count averages the middle two',
            aggregate: Score.median({name: 'mid'}),
            scores: [4, 1, undefined, 3, 2],
            expected: {name: 'mid', value: Option.some(2.5)},
        },
        {
            description: 'mean without scores',
            aggregate: Score.mean(),
            scores: [undefined],
            expected: {name: 'mean', value: Option.none()},
        },
        {
            description: 'mean skips unscored results',
            aggregate: Score.mean({name: 'avg'}),
            scores: [1, undefined, 2],
            expected: {name: 'avg', value: Option.some(1.5)},
        },
        {
            description: 'min without scores',
            aggregate: Score.min(),
            scores: [],
            expected: {name: 'min', value: Option.none()},
        },
        {
            description: 'min skips unscored results',
            aggregate: Score.min({name: 'best'}),
            scores: [3, undefined, -1, 2],
            expected: {name: 'best', value: Option.some(-1)},
        },
        {
            description: 'max without scores',
            aggregate: Score.max(),
            scores: [undefined],
            expected: {name: 'max', value: Option.none()},
        },
        {
            description: 'max skips unscored results',
            aggregate: Score.max({name: 'worst'}),
            scores: [-3, undefined, -1, -2],
            expected: {name: 'worst', value: Option.some(-1)},
        },
        {
            description: 'percentile without scores',
            aggregate: Score.percentile({p: 95}),
            scores: [undefined],
            expected: {name: 'p95', value: Option.none()},
        },
        {
            description: 'percentile interpolates between scores',
            aggregate: Score.percentile({p: 95}),
            scores: [4, undefined, 2, 1, 3],
            expected: {name: 'p95', value: Option.some(3.85)},
        },
        {
            description: 'percentile at 0 is the smallest score',
            aggregate: Score.percentile({p: 0, name: 'floor'}),
            scores: [2, 1, 3],
            expected: {name: 'floor', value: Option.some(1)},
        },
        {
            description: 'percentile at 100 is the largest score',
            aggregate: Score.percentile({p: 100, name: 'ceiling'}),
            scores: [2, 10, 3],
            expected: {name: 'ceiling', value: Option.some(10)},
        },
        {
            description: 'count without results',
            aggregate: Score.count(),
            scores: [],
            expected: {name: 'scored', value: Option.some(0)},
        },
        {
            description: 'count counts a score of 0 and skips unscored results',
            aggregate: Score.count({name: 'n'}),
            scores: [1, undefined, 0],
            expected: {name: 'n', value: Option.some(2)},
        },
    ])('$description', ({aggregate, scores, expected}) => {
        t.expect(run(aggregate, scores)).toStrictEqual(expected);
    });

    t.it.each([-1, 101, Number.NaN])('percentile rejects p = %s', p => {
        t.expect(() => Score.percentile({p})).toThrow(RangeError);
    });
});
