import {Schema} from 'effect';

import type {ConfusionLabel} from '../Classify.js';
import {NEGATIVE, NEUTRAL, POSITIVE, type Valence} from '../Valence.js';

export const values = {
    TN: 'TN',
    TP: 'TP',
    FP: 'FP',
    FN: 'FN',
} as const;

export const ConfusionLabelSchema = Schema.Literals(['TP', 'TN', 'FP', 'FN']);

/** `TP` and `TN` are positive, `FP` and `FN` negative, and every other label neutral. */
export const defaultValence = (label: string): Valence =>
    label === 'TP' || label === 'TN'
        ? POSITIVE
        : label === 'FP' || label === 'FN'
          ? NEGATIVE
          : NEUTRAL;

export const defaultIsNil = <I>(x: I): boolean => x === null || x === undefined;

export const makeClassify =
    <O, T>({
        isEqual,
        isOutputNil = defaultIsNil,
        isExpectedNil = defaultIsNil,
    }: {
        /**
         * Ideally, `isEqual` should remain the same over the lifetime of a test suite.
         * As previous test results are not re-evaluated (at this time) using an updated
         * `isEqual`, they might be confusing.
         */
        isEqual: (output: O, expected: T) => boolean;
        isOutputNil?: (output: O) => boolean;
        isExpectedNil?: (expected: T) => boolean;
    }): ((output: O, expected: T) => ConfusionLabel) =>
    (output, expected) => {
        const oNil = isOutputNil(output);
        const eNil = isExpectedNil(expected);

        if (oNil && eNil) {
            return values.TN;
        }

        if (!oNil && !eNil) {
            return isEqual(output, expected) ? values.TP : values.FP;
        }

        if (!oNil && eNil) {
            return values.FP;
        }

        return values.FN;
    };
