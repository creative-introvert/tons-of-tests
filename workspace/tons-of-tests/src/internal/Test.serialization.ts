import {Effect, Schema} from 'effect';

import {LabelSchema} from '../Label.js';
import {TestEvaluationNotFound} from '../RepositoryError.js';
import type {TestResult} from '../Test.js';
import type {TestResultSchemas, TestRun} from '../Test.repository.js';
import {TestValueChanged, TestValueError} from '../TestValueError.js';

/** Stable JSON object order, including records; array order remains significant. */
export const stringifyJson = (value: Schema.Json): string => {
    if (Array.isArray(value)) return `[${value.map(stringifyJson).join(',')}]`;
    if (value !== null && typeof value === 'object') {
        return `{${Object.entries<Schema.Json>(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(
                ([key, entry]) =>
                    `${JSON.stringify(key)}:${stringifyJson(entry)}`,
            )
            .join(',')}}`;
    }
    return JSON.stringify(value);
};

type ValueContext = Pick<
    TestValueError,
    'suite' | 'caseNumber' | 'evaluation' | 'field'
>;

const decodeJsonText = Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Json),
);
const decodeLabel = Schema.decodeUnknownEffect(LabelSchema);
const decodeMeasure = Schema.decodeUnknownEffect(Schema.Finite);

export const makeValueCodec = <T>(schema: Schema.Codec<T, unknown>) => {
    const json = Schema.toCodecJson(schema);
    const options = {onExcessProperty: 'error'} as const;
    const encodeJson = Schema.encodeEffect(json, options);
    const decodeJson = Schema.decodeEffect(json, options);
    const decodeText = Schema.decodeUnknownEffect(
        Schema.fromJsonString(json),
        options,
    );
    const equals = Schema.toEquivalence(schema);
    /** Returns the stored JSON and the value decoded from it, which shares no references with `value`. */
    const roundTrip = Effect.fnUntraced(function* (
        value: T,
        context: ValueContext,
    ) {
        const encoded = yield* encodeJson(value).pipe(
            Effect.mapError(
                cause =>
                    new TestValueError({
                        ...context,
                        operation: 'encode',
                        cause,
                    }),
            ),
        );
        // Use the actual stored key order for both fresh and cached reports.
        const canonical = yield* decodeJsonText(stringifyJson(encoded)).pipe(
            Effect.mapError(
                cause =>
                    new TestValueError({
                        ...context,
                        operation: 'roundTrip',
                        cause,
                    }),
            ),
        );
        const restored = yield* decodeJson(canonical).pipe(
            Effect.mapError(
                cause =>
                    new TestValueError({
                        ...context,
                        operation: 'roundTrip',
                        cause,
                    }),
            ),
        );
        if (!equals(value, restored)) {
            return yield* new TestValueChanged(context);
        }
        return {json: canonical, value: restored};
    });
    const encode = (value: T, context: ValueContext) =>
        Effect.map(roundTrip(value, context), ({json}) => json);
    const decode = (text: unknown, context: ValueContext) =>
        decodeText(text).pipe(
            Effect.mapError(
                cause =>
                    new TestValueError({
                        ...context,
                        operation: 'decode',
                        cause,
                    }),
            ),
        );
    return {roundTrip, encode, decode};
};

/**
 * Reuse the same conversions for result IDs, storage, and reports. Builds one
 * value codec per evaluation, once, and picks it by `result.evaluation`.
 */
export const makeResultCodec = <I>(
    suite: TestResultSchemas<I>,
    suiteName: string,
) => {
    const input = makeValueCodec(suite.schemas.testCase.input);
    const evaluations = new Map(
        Object.entries(suite.evaluations).map(([name, {schemas}]) => [
            name,
            {
                actual: makeValueCodec(schemas.actual),
                expected: makeValueCodec(schemas.expected),
            },
        ]),
    );
    /**
     * Returns the stored form and `value` with `input`, `actual`, and `expected`
     * decoded from it. Later changes to the original objects affect neither.
     */
    const roundTrip = Effect.fnUntraced(function* <
        A extends Pick<
            TestResult<I>,
            | 'input'
            | 'actual'
            | 'expected'
            | 'evaluation'
            | 'caseIndex'
            | 'label'
        > & {readonly measure?: number | undefined},
    >(value: A) {
        const {
            input: inputValue,
            actual: actualValue,
            expected: expectedValue,
            measure,
            ...metadata
        } = value;
        const codecs = evaluations.get(value.evaluation);
        if (codecs === undefined) {
            return yield* Effect.die(
                new Error(
                    `${suiteName}: cannot encode a result of evaluation ${JSON.stringify(value.evaluation)}, which the suite does not define`,
                ),
            );
        }
        const context = {
            suite: suiteName,
            caseNumber: value.caseIndex + 1,
            evaluation: value.evaluation,
        };
        const label = yield* decodeLabel(value.label).pipe(
            Effect.mapError(
                cause =>
                    new TestValueError({
                        ...context,
                        field: 'evaluation.label',
                        operation: 'encode',
                        cause,
                    }),
            ),
        );
        const measured =
            measure === undefined
                ? {}
                : {
                      measure: yield* decodeMeasure(measure).pipe(
                          Effect.mapError(
                              cause =>
                                  new TestValueError({
                                      ...context,
                                      field: 'evaluation.measure',
                                      operation: 'encode',
                                      cause,
                                  }),
                          ),
                      ),
                  };
        const inputs = yield* input.roundTrip(inputValue, {
            ...context,
            field: 'testCase.input',
        });
        const actuals = yield* codecs.actual.roundTrip(actualValue, {
            ...context,
            field: 'evaluation.actual',
        });
        const expecteds = yield* codecs.expected.roundTrip(expectedValue, {
            ...context,
            field: 'evaluation.expected',
        });
        return {
            encoded: {
                ...metadata,
                label,
                ...measured,
                input: inputs.json,
                actual: actuals.json,
                expected: expecteds.json,
            },
            detached: {
                ...value,
                input: inputs.value,
                actual: actuals.value,
                expected: expecteds.value,
            },
        };
    });
    const encode = <A extends Parameters<typeof roundTrip>[0]>(value: A) =>
        Effect.map(roundTrip(value), ({encoded}) => encoded);
    /** `run` is the run being read. It names the run in `TestEvaluationNotFound`. */
    const decode = Effect.fnUntraced(function* (
        value: TestResult<string, string, string>,
        run: TestRun,
    ) {
        const codecs = evaluations.get(value.evaluation);
        if (codecs === undefined) {
            return yield* new TestEvaluationNotFound({
                suite: run.suite,
                evaluation: value.evaluation,
                store: run.store,
                runId: run.id,
            });
        }
        const context = {
            suite: suiteName,
            caseNumber: value.caseIndex + 1,
            evaluation: value.evaluation,
        };
        const decoded: TestResult<I> = {
            ...value,
            input: yield* input.decode(value.input, {
                ...context,
                field: 'testCase.input',
            }),
            actual: yield* codecs.actual.decode(value.actual, {
                ...context,
                field: 'evaluation.actual',
            }),
            expected: yield* codecs.expected.decode(value.expected, {
                ...context,
                field: 'evaluation.expected',
            }),
        };
        return decoded;
    });
    return {roundTrip, encode, decode};
};
