import {Schema} from 'effect';

import type {ConfusionLabel} from '../Classify.js';
import {NEGATIVE, NEUTRAL, POSITIVE, type Valence} from '../Valence.js';

export const confusionLabels = {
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
        isActualNil = defaultIsNil,
        isExpectedNil = defaultIsNil,
    }: {
        /**
         * Ideally, `isEqual` should remain the same over the lifetime of a test suite.
         * Older results are not evaluated again (at this time) with an updated
         * `isEqual`, so they might be confusing.
         */
        isEqual: (actual: O, expected: T) => boolean;
        isActualNil?: (actual: O) => boolean;
        isExpectedNil?: (expected: T) => boolean;
    }): ((actual: O, expected: T) => ConfusionLabel) =>
    (actual, expected) => {
        const aNil = isActualNil(actual);
        const eNil = isExpectedNil(expected);

        if (aNil && eNil) {
            return confusionLabels.TN;
        }

        if (!aNil && !eNil) {
            return isEqual(actual, expected)
                ? confusionLabels.TP
                : confusionLabels.FP;
        }

        if (!aNil && eNil) {
            return confusionLabels.FP;
        }

        return confusionLabels.FN;
    };
