import * as t from '@effect/vitest';
import {Option, Schema} from 'effect';

import type * as Aggregate from './Aggregate.js';
import * as Label from './Label.js';
import * as Valence from './Valence.js';

const run = (aggregate: Aggregate.Aggregate, labels: ReadonlyArray<string>) => {
    const fold = aggregate.start();
    for (const label of labels) {
        fold.step({result: null, expected: null, label});
    }
    return {
        name: aggregate.name,
        label: aggregate.label,
        valence: aggregate.valence,
        value: fold.finish(),
    };
};

const labels = ['TP', 'FP', 'refused', 'TP'];

t.describe('label aggregates', () => {
    t.it.each([
        {
            description: 'count of TP is positive',
            aggregate: Label.count({label: 'TP'}),
            labels,
            expected: {
                name: 'count:TP',
                label: 'TP',
                valence: Valence.POSITIVE,
                value: Option.some(2),
            },
        },
        {
            description: 'count of TN is positive',
            aggregate: Label.count({label: 'TN'}),
            labels,
            expected: {
                name: 'count:TN',
                label: 'TN',
                valence: Valence.POSITIVE,
                value: Option.some(0),
            },
        },
        {
            description: 'count of FN without results is negative',
            aggregate: Label.count({label: 'FN'}),
            labels: [],
            expected: {
                name: 'count:FN',
                label: 'FN',
                valence: Valence.NEGATIVE,
                value: Option.some(0),
            },
        },
        {
            description: 'count of a custom label is neutral',
            aggregate: Label.count({label: 'refused'}),
            labels,
            expected: {
                name: 'count:refused',
                label: 'refused',
                valence: Valence.NEUTRAL,
                value: Option.some(1),
            },
        },
        {
            description: 'count with explicit valence and name',
            aggregate: Label.count({
                label: 'FP',
                valence: Valence.NEUTRAL,
                name: 'false positives',
            }),
            labels,
            expected: {
                name: 'false positives',
                label: 'FP',
                valence: Valence.NEUTRAL,
                value: Option.some(1),
            },
        },
        {
            description: 'share of TP is positive',
            aggregate: Label.share({label: 'TP'}),
            labels,
            expected: {
                name: 'share:TP',
                label: 'TP',
                valence: Valence.POSITIVE,
                value: Option.some(0.5),
            },
        },
        {
            description: 'share of FP is negative',
            aggregate: Label.share({label: 'FP'}),
            labels,
            expected: {
                name: 'share:FP',
                label: 'FP',
                valence: Valence.NEGATIVE,
                value: Option.some(0.25),
            },
        },
        {
            description: 'share of a custom label with explicit valence',
            aggregate: Label.share({
                label: 'refused',
                valence: Valence.NEGATIVE,
            }),
            labels,
            expected: {
                name: 'share:refused',
                label: 'refused',
                valence: Valence.NEGATIVE,
                value: Option.some(0.25),
            },
        },
        {
            description: 'share without results',
            aggregate: Label.share({label: 'refused', name: 'refusals'}),
            labels: [],
            expected: {
                name: 'refusals',
                label: 'refused',
                valence: Valence.NEUTRAL,
                value: Option.none(),
            },
        },
    ])('$description', ({aggregate, labels, expected}) => {
        t.expect(run(aggregate, labels)).toStrictEqual(expected);
    });

    t.it.each([
        {aggregate: 'count', make: Label.count, label: 'FP '},
        {aggregate: 'share', make: Label.share, label: 'FP,TP'},
        {aggregate: 'count', make: Label.count, label: ''},
    ])('$aggregate rejects the label $label', ({make, label}) => {
        t.expect(() => make({label})).toThrow(Schema.SchemaError);
    });
});
