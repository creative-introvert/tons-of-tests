import {Option, Schema} from 'effect';

import * as Aggregate from './Aggregate.js';
import {defaultValence} from './internal/Classify.js';
import type {Valence} from './Valence.js';

/**
 * Names keep their exact spelling and case. They must be non-empty, have no
 * leading or trailing whitespace, and contain no commas or ASCII control characters.
 */
export const LabelSchema = Schema.String.check(
    Schema.isMinLength(1),
    Schema.isTrimmed(),
    // oxlint-disable-next-line no-control-regex -- Label names must exclude ASCII control characters.
    Schema.isPattern(/^[^,\u0000-\u001F\u007F]+$/u),
);
export type Label = typeof LabelSchema.Type;

const requireLabel = Schema.decodeSync(LabelSchema);

type Options = {
    readonly label: Label;
    /** Defaults to `POSITIVE` for `TP` and `TN`, `NEGATIVE` for `FP` and `FN`, else `NEUTRAL`. */
    readonly valence?: Valence;
    readonly name?: string;
    readonly description?: string;
};

/**
 * Counts results with `label`. Default name: `count:<label>`.
 *
 * @throws SchemaError when `label` breaks the `LabelSchema` rules.
 */
export const count = ({
    label,
    valence = defaultValence(label),
    name = `count:${label}`,
    ...options
}: Options): Aggregate.Aggregate => ({
    ...Aggregate.make({
        ...options,
        name,
        valence,
        unit: null,
        initial: () => 0,
        step: (n, result) => (result.label === label ? n + 1 : n),
        finish: n => Option.some(n),
    }),
    label: requireLabel(label),
});

/**
 * Divides the number of results with `label` by the number of results of the
 * evaluation. Unlike counts, shares stay comparable when the number of cases
 * changes. Default name: `share:<label>`.
 *
 * @throws SchemaError when `label` breaks the `LabelSchema` rules.
 */
export const share = ({
    label,
    valence = defaultValence(label),
    name = `share:${label}`,
    ...options
}: Options): Aggregate.Aggregate => ({
    ...Aggregate.make({
        ...options,
        name,
        valence,
        unit: null,
        format: value => value.toFixed(2),
        initial: () => ({matching: 0, total: 0}),
        step: ({matching, total}, result) => ({
            matching: result.label === label ? matching + 1 : matching,
            total: total + 1,
        }),
        finish: ({matching, total}) =>
            total === 0 ? Option.none() : Option.some(matching / total),
    }),
    label: requireLabel(label),
});
