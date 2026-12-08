import * as t from '@effect/vitest';
import {Option} from 'effect';

import * as Aggregate from './Aggregate.js';

const rootMeanSquare = Aggregate.make({
    name: 'rms',
    initial: () => ({sumSq: 0, n: 0}),
    step: (state, {score}) =>
        score === undefined
            ? state
            : {sumSq: state.sumSq + score ** 2, n: state.n + 1},
    finish: ({sumSq, n}) =>
        n === 0 ? Option.none() : Option.some(Math.sqrt(sumSq / n)),
});

const result = (score?: number) => ({
    result: null,
    expected: null,
    label: 'TP',
    score,
});

t.describe('make', () => {
    t.it('folds results into the reported value', () => {
        const fold = rootMeanSquare.start();
        for (const score of [3, undefined, 4]) fold.step(result(score));
        t.expect(fold.finish()).toStrictEqual(Option.some(Math.sqrt(12.5)));
    });

    t.it('keeps separate state for each start', () => {
        const first = rootMeanSquare.start();
        const second = rootMeanSquare.start();
        first.step(result(3));
        first.step(result(4));
        second.step(result(2));
        t.expect([first.finish(), second.finish()]).toStrictEqual([
            Option.some(Math.sqrt(12.5)),
            Option.some(2),
        ]);
    });
});
