import {Option} from 'effect';

import * as Aggregate from './Aggregate.js';
import * as internal from './internal/Classify.js';
import type {Label} from './Label.js';
import {POSITIVE} from './Valence.js';

/** These labels alone determine precision and recall. */
export const ConfusionLabelSchema = internal.ConfusionLabelSchema;
export type ConfusionLabel = typeof ConfusionLabelSchema.Type;

export const confusionLabels = internal.confusionLabels;
export const defaultIsNil = internal.defaultIsNil;
export const makeClassify = internal.makeClassify;

export type Classify<O, T> = (actual: O, expected: T) => Label;

type Options = {readonly name?: string; readonly description?: string};

const ratio = (
    options: Options & {readonly name: string},
    other: Extract<ConfusionLabel, 'FP' | 'FN'>,
): Aggregate.Aggregate =>
    Aggregate.make({
        ...options,
        valence: POSITIVE,
        unit: null,
        format: value => value.toFixed(2),
        initial: () => ({tp: 0, other: 0}),
        step: (state, {label}) =>
            label === 'TP'
                ? {...state, tp: state.tp + 1}
                : label === other
                  ? {...state, other: state.other + 1}
                  : state,
        finish: ({tp, other}) =>
            tp + other === 0 ? Option.none() : Option.some(tp / (tp + other)),
    });

/**
 * `TP / (TP + FP)`. Reads only `TP` and `FP`, so custom labels drop out.
 * Returns `Option.none()` when there are neither.
 */
export const precision = ({
    name = 'precision',
    ...options
}: Options = {}): Aggregate.Aggregate => ratio({...options, name}, 'FP');

/**
 * `TP / (TP + FN)`. Reads only `TP` and `FN`, so custom labels drop out.
 * Returns `Option.none()` when there are neither.
 */
export const recall = ({
    name = 'recall',
    ...options
}: Options = {}): Aggregate.Aggregate => ratio({...options, name}, 'FN');
