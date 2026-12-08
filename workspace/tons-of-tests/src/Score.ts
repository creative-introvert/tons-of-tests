import {Option} from 'effect';

import * as Aggregate from './Aggregate.js';
import {NEUTRAL} from './Valence.js';

/*
 * Score aggregates skip results without a score. Except for `count`, they
 * return `Option.none()` when no result has a score, and use their evaluation's
 * valence.
 */

type Options = {readonly name?: string};

const fold = (
    name: string,
    finish: (state: {n: number; value: number}) => number,
    step: (value: number, score: number) => number,
    initial: number,
) =>
    Aggregate.make({
        name,
        initial: () => ({n: 0, value: initial}),
        step: (state, {score}) =>
            score === undefined
                ? state
                : {n: state.n + 1, value: step(state.value, score)},
        finish: state =>
            state.n === 0 ? Option.none() : Option.some(finish(state)),
    });

/** Arithmetic mean. */
export const mean = ({name = 'mean'}: Options = {}): Aggregate.Aggregate =>
    fold(
        name,
        ({n, value}) => value / n,
        (sum, score) => sum + score,
        0,
    );

/** Smallest score. */
export const min = ({name = 'min'}: Options = {}): Aggregate.Aggregate =>
    fold(name, ({value}) => value, Math.min, Number.POSITIVE_INFINITY);

/** Largest score. */
export const max = ({name = 'max'}: Options = {}): Aggregate.Aggregate =>
    fold(name, ({value}) => value, Math.max, Number.NEGATIVE_INFINITY);

/**
 * Sorts the scores and takes the zero-based rank `p / 100 * (n - 1)`. Between
 * two scores, it interpolates linearly. Keeps every score of its evaluation.
 * Default name: `p<p>`, for example `p95`.
 *
 * @throws RangeError when `p` is not finite or lies outside 0–100.
 */
export const percentile = ({
    p,
    name = `p${p}`,
}: Options & {readonly p: number}): Aggregate.Aggregate => {
    if (!Number.isFinite(p) || p < 0 || p > 100) {
        throw new RangeError(
            `percentile: p must be a finite number from 0 to 100, got ${p}`,
        );
    }
    return Aggregate.make({
        name,
        initial: (): number[] => [],
        step: (scores, {score}) => {
            if (score !== undefined) scores.push(score);
            return scores;
        },
        finish: scores => {
            if (scores.length === 0) return Option.none();
            const sorted = scores.toSorted((a, b) => a - b);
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

/** `percentile` at 50. Keeps every score of its evaluation. */
export const median = ({name = 'median'}: Options = {}): Aggregate.Aggregate =>
    percentile({p: 50, name});

/** Number of results with a score. Default name: `scored`. */
export const count = ({name = 'scored'}: Options = {}): Aggregate.Aggregate =>
    Aggregate.make({
        name,
        valence: NEUTRAL,
        initial: () => 0,
        step: (n, {score}) => (score === undefined ? n : n + 1),
        finish: n => Option.some(n),
    });
