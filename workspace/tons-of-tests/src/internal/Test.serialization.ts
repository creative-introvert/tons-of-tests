import {Effect, Schema, SchemaIssue} from 'effect';

import {LabelSchema} from '../Label.js';
import {TestEvaluationNotFound} from '../RepositoryError.js';
import type {TestResult} from '../Test.js';
import type {TestResultSchemas, TestRun} from '../Test.repository.js';
import {TestValueError} from '../TestValueError.js';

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
const decodeScore = Schema.decodeUnknownEffect(Schema.Finite);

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
            return yield* new TestValueError({
                ...context,
                operation: 'roundTrip',
                cause: new Schema.SchemaError(
                    new SchemaIssue.InvalidValue({
                        message: 'Decoding the saved JSON changed the value',
                    }),
                ),
            });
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
                result: makeValueCodec(schemas.result),
                expected: makeValueCodec(schemas.expected),
            },
        ]),
    );
    /**
     * Returns the stored form and `value` with `input`, `result`, and `expected`
     * decoded from it. Later changes to the original objects affect neither.
     */
    const roundTrip = Effect.fnUntraced(function* <
        A extends Pick<
            TestResult<I>,
            | 'input'
            | 'result'
            | 'expected'
            | 'evaluation'
            | 'ordering'
            | 'label'
        > & {readonly score?: number | undefined},
    >(value: A) {
        const {
            input: inputValue,
            result: resultValue,
            expected: expectedValue,
            score,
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
            caseNumber: value.ordering + 1,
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
        const scored =
            score === undefined
                ? {}
                : {
                      score: yield* decodeScore(score).pipe(
                          Effect.mapError(
                              cause =>
                                  new TestValueError({
                                      ...context,
                                      field: 'evaluation.score',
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
        const results = yield* codecs.result.roundTrip(resultValue, {
            ...context,
            field: 'evaluation.result',
        });
        const expecteds = yield* codecs.expected.roundTrip(expectedValue, {
            ...context,
            field: 'evaluation.expected',
        });
        return {
            encoded: {
                ...metadata,
                label,
                ...scored,
                input: inputs.json,
                result: results.json,
                expected: expecteds.json,
            },
            detached: {
                ...value,
                input: inputs.value,
                result: results.value,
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
                testSuiteName: run.name,
                evaluation: value.evaluation,
                store: run.store,
                testRunId: run.id,
            });
        }
        const context = {
            suite: suiteName,
            caseNumber: value.ordering + 1,
            evaluation: value.evaluation,
        };
        const decoded: TestResult<I> = {
            ...value,
            input: yield* input.decode(value.input, {
                ...context,
                field: 'testCase.input',
            }),
            result: yield* codecs.result.decode(value.result, {
                ...context,
                field: 'evaluation.result',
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
