import * as t from '@effect/vitest';
import {Option, Schema} from 'effect';

import type * as Aggregate from '../Aggregate.js';
import {precision, recall} from '../Classify.js';
import {makeClassify, confusionLabels} from './Classify.js';

const classify = makeClassify<unknown, unknown>({
    isEqual: Schema.toEquivalence(Schema.Unknown),
});

t.describe('makeClassify', () => {
    t.test.each([
        {
            description: 'both nil -> TN',
            actual: null,
            expected: null,
            label: confusionLabels.TN,
        },
        {
            description: 'both nil (undefined) -> TN',
            actual: undefined,
            expected: undefined,
            label: confusionLabels.TN,
        },
        {
            description: 'equal non-nil -> TP',
            actual: 1,
            expected: 1,
            label: confusionLabels.TP,
        },
        {
            description: 'equal objects -> TP',
            actual: {a: 1},
            expected: {a: 1},
            label: confusionLabels.TP,
        },
        {
            description: 'unequal non-nil -> FP',
            actual: 2,
            expected: 1,
            label: confusionLabels.FP,
        },
        {
            description: 'actual present, expected nil -> FP',
            actual: 1,
            expected: null,
            label: confusionLabels.FP,
        },
        {
            description: 'actual nil, expected present -> FN',
            actual: null,
            expected: 1,
            label: confusionLabels.FN,
        },
        {
            description: 'actual nil, expected present (undefined) -> FN',
            actual: undefined,
            expected: 0,
            label: confusionLabels.FN,
        },
    ])('$description', ({actual, expected, label}) => {
        t.expect(classify(actual, expected)).toBe(label);
    });
});

const run = (aggregate: Aggregate.Aggregate, labels: ReadonlyArray<string>) => {
    const fold = aggregate.start();
    for (const label of labels) {
        fold.step({actual: null, expected: null, label});
    }
    return {name: aggregate.name, value: fold.finish()};
};

t.describe('precision and recall', () => {
    t.test.each([
        {
            description: 'precision ignores FN, TN, and custom labels',
            aggregate: precision(),
            labels: ['TP', 'FP', 'TP', 'FN', 'TN', 'refused'],
            expected: {name: 'precision', value: Option.some(2 / 3)},
        },
        {
            description: 'precision without TP or FP -> none',
            aggregate: precision({name: 'p'}),
            labels: ['FN', 'TN', 'refused'],
            expected: {name: 'p', value: Option.none()},
        },
        {
            // Precision of these labels would be 1/2.
            description: 'recall ignores FP, TN, and custom labels',
            aggregate: recall(),
            labels: ['TP', 'FN', 'FN', 'FP', 'TN', 'refused'],
            expected: {name: 'recall', value: Option.some(1 / 3)},
        },
        {
            description: 'recall without TP or FN -> none',
            aggregate: recall({name: 'r'}),
            labels: ['FP', 'TN', 'refused'],
            expected: {name: 'r', value: Option.none()},
        },
    ])('$description', ({aggregate, labels, expected}) => {
        t.expect(run(aggregate, labels)).toStrictEqual(expected);
    });
});
