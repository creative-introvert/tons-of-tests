import type {Option} from 'effect';

import {formatNumber} from './internal/common.js';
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
    /** Set by `Label.count` and `Label.share`. Gives this label its valence in result rows. */
    readonly label?: Label;
    readonly format: (value: number) => string;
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
    /** Defaults to whole numbers as they are and other numbers with two decimals. */
    readonly format?: (value: number) => string;
    readonly initial: () => S;
    readonly step: (state: S, result: EvaluationResult<A, B>) => S;
    readonly finish: (state: S) => Option.Option<number>;
}): Aggregate<A, B> => ({
    name: options.name,
    ...(options.valence === undefined ? {} : {valence: options.valence}),
    format: options.format ?? formatNumber,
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
