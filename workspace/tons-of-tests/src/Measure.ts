import {Option} from 'effect';

import * as Aggregate from './Aggregate.js';
import {NEUTRAL} from './Valence.js';

/*
 * Measure aggregates skip results without a measure. Except for `count`, they
 * return `Option.none()` when no result has a measure, and use their evaluation's
 * valence and unit. `count` has no unit.
 */

type Options = {
    readonly name?: string;
    readonly description?: string;
    /** See `Aggregate.make`. Use it for units that go before the number, such as `$`. */
    readonly format?: (value: number, unit: string | undefined) => string;
};

const fold = (
    options: Options & {readonly name: string},
    finish: (state: {n: number; value: number}) => number,
    step: (value: number, measure: number) => number,
    initial: number,
) =>
    Aggregate.make({
        ...options,
        initial: () => ({n: 0, value: initial}),
        step: (state, {measure}) =>
            measure === undefined
                ? state
                : {n: state.n + 1, value: step(state.value, measure)},
        finish: state =>
            state.n === 0 ? Option.none() : Option.some(finish(state)),
    });

/** Arithmetic mean. */
export const mean = ({
    name = 'mean',
    ...options
}: Options = {}): Aggregate.Aggregate =>
    fold(
        {...options, name},
        ({n, value}) => value / n,
        (sum, measure) => sum + measure,
        0,
    );

/** Smallest measure. */
export const min = ({
    name = 'min',
    ...options
}: Options = {}): Aggregate.Aggregate =>
    fold(
        {...options, name},
        ({value}) => value,
        Math.min,
        Number.POSITIVE_INFINITY,
    );

/** Largest measure. */
export const max = ({
    name = 'max',
    ...options
}: Options = {}): Aggregate.Aggregate =>
    fold(
        {...options, name},
        ({value}) => value,
        Math.max,
        Number.NEGATIVE_INFINITY,
    );

/**
 * Sorts the measures and takes the zero-based rank `p / 100 * (n - 1)`. Between
 * two measures, it interpolates linearly. Keeps every measure of its evaluation.
 * Default name: `p<p>`, for example `p95`.
 *
 * @throws RangeError when `p` is not finite or lies outside 0–100.
 */
export const percentile = ({
    p,
    name = `p${p}`,
    ...options
}: Options & {readonly p: number}): Aggregate.Aggregate => {
    if (!Number.isFinite(p) || p < 0 || p > 100) {
        throw new RangeError(
            `percentile: p must be a finite number from 0 to 100, got ${p}`,
        );
    }
    return Aggregate.make({
        ...options,
        name,
        initial: (): number[] => [],
        step: (measures, {measure}) => {
            if (measure !== undefined) measures.push(measure);
            return measures;
        },
        finish: measures => {
            if (measures.length === 0) return Option.none();
            const sorted = measures.toSorted((a, b) => a - b);
            const rank = (p * (sorted.length - 1)) / 100;
            const lower = Math.floor(rank);
            const upper = Math.ceil(rank);
            const weight = rank - lower;
            // Weighting each side avoids `upper - lower`, which can overflow.
            return Option.some(
                sorted[lower] * (1 - weight) + sorted[upper] * weight,
            );
        },
    });
};

/** `percentile` at 50. Keeps every measure of its evaluation. */
export const median = ({
    name = 'median',
    ...options
}: Options = {}): Aggregate.Aggregate => percentile({...options, p: 50, name});

/** Number of results with a measure. Default name: `count`. */
export const count = ({
    name = 'count',
    ...options
}: Options = {}): Aggregate.Aggregate =>
    Aggregate.make({
        ...options,
        name,
        valence: NEUTRAL,
        unit: null,
        initial: () => 0,
        step: (n, {measure}) => (measure === undefined ? n : n + 1),
        finish: n => Option.some(n),
    });
