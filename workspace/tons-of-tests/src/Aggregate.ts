import type {Option} from 'effect';

import {formatNumber, withUnit} from './internal/common.js';
import type {Label} from './Label.js';
import type {EvaluationResult} from './Test.js';
import type {Valence} from './Valence.js';

/**
 * A named fold over the results of one evaluation. Reports compute aggregates
 * when they show a run, so changing them also applies to older runs.
 */
export type Aggregate<A = unknown, B = unknown> = {
    /** Column header. Unique within its evaluation. */
    readonly name: string;
    /** Without one, the aggregate uses its evaluation's valence. */
    readonly valence?: Valence;
    /**
     * Without one, the aggregate uses its evaluation's unit.
     * `null` means no unit. Counts and ratios use `null`.
     */
    readonly unit?: string | null;
    /** Reports list it in the LEGEND table under STATS. */
    readonly description?: string;
    /** Set by `Label.count` and `Label.share`. Gives this label its valence in result rows. */
    readonly label?: Label;
    /**
     * `unit` is the aggregate's unit, else its evaluation's. `undefined` means
     * no unit. Diff stats also format `Δ` with this function.
     */
    readonly format: (value: number, unit: string | undefined) => string;
    /** Starts one fold, for one evaluation in one run. */
    readonly start: () => {
        readonly step: (result: EvaluationResult<A, B>) => void;
        readonly finish: () => Option.Option<number>;
    };
};

/**
 * `initial` creates a state, `step` updates it with each result, and `finish`
 * turns the final state into the reported value. Return `Option.none()` when
 * there is nothing to report. Keep the functions pure.
 */
export const make = <S, A = unknown, B = unknown>(options: {
    readonly name: string;
    readonly valence?: Valence;
    readonly unit?: string | null;
    readonly description?: string;
    /**
     * Defaults to whole numbers as they are and other numbers with two
     * decimals, followed by a space and the unit when there is one.
     */
    readonly format?: (value: number, unit: string | undefined) => string;
    readonly initial: () => S;
    readonly step: (state: S, result: EvaluationResult<A, B>) => S;
    readonly finish: (state: S) => Option.Option<number>;
}): Aggregate<A, B> => ({
    name: options.name,
    ...(options.valence === undefined ? {} : {valence: options.valence}),
    ...(options.unit === undefined ? {} : {unit: options.unit}),
    ...(options.description === undefined
        ? {}
        : {description: options.description}),
    format:
        options.format ??
        ((value, unit) => withUnit(formatNumber(value), unit)),
    start: () => {
        let state = options.initial();
        return {
            step: result => {
                state = options.step(state, result);
            },
            finish: () => options.finish(state),
        };
    },
});
