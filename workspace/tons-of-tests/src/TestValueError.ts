import {Schema} from 'effect';

const location = {
    suite: Schema.String,
    caseNumber: Schema.Int,
    evaluation: Schema.optionalKey(Schema.String),
    field: Schema.Literals([
        'testCase.input',
        'testCase.expected',
        'evaluation.actual',
        'evaluation.expected',
        'evaluation.label',
        'evaluation.measure',
    ]),
};

const describeLocation = (error: {
    readonly suite: string;
    readonly caseNumber: number;
    readonly evaluation?: string;
}) =>
    error.evaluation === undefined
        ? `${error.suite}, case ${error.caseNumber}`
        : `${error.suite}, case ${error.caseNumber}, evaluation ${JSON.stringify(error.evaluation)}`;

/** A suite value does not match its schema. */
export class TestValueError extends Schema.TaggedError<
    TestValueError,
    {readonly brand: unique symbol}
>()('TestValueError', {
    ...location,
    operation: Schema.Literals(['encode', 'decode', 'roundTrip']),
    cause: Schema.instanceOf(Schema.SchemaError),
}) {
    override get message() {
        const problem =
            this.operation === 'encode'
                ? `${this.field} does not match its schema, so it cannot be saved`
                : this.operation === 'decode'
                  ? `the saved ${this.field} does not match the current schema`
                  : `${this.field} cannot be read back after saving it as JSON`;
        return `${describeLocation(this)}: ${problem}.\n${this.cause.message}`;
    }
}

/**
 * Saving a suite value as JSON and reading it back gave a different value.
 * The value's schema loses information.
 */
export class TestValueChanged extends Schema.TaggedError<
    TestValueChanged,
    {readonly brand: unique symbol}
>()('TestValueChanged', location) {
    override get message() {
        return `${describeLocation(this)}: ${this.field} changed after it was saved as JSON and read back. Its schema loses information.`;
    }
}
