import {Schema} from 'effect';

/** A suite value could not be converted without losing information. */
export class TestValueError extends Schema.TaggedError<
    TestValueError,
    {readonly brand: unique symbol}
>()('TestValueError', {
    suite: Schema.String,
    caseNumber: Schema.Int,
    evaluation: Schema.optionalKey(Schema.String),
    field: Schema.Literals([
        'testCase.input',
        'testCase.expected',
        'evaluation.result',
        'evaluation.expected',
        'evaluation.label',
        'evaluation.score',
    ]),
    operation: Schema.Literals(['encode', 'decode', 'roundTrip']),
    cause: Schema.instanceOf(Schema.SchemaError),
}) {
    override get message() {
        const evaluation =
            this.evaluation === undefined
                ? ''
                : `, evaluation ${this.evaluation}`;
        return `${this.suite}, case ${this.caseNumber}${evaluation}, ${this.field} (${this.operation}): ${this.cause.message}`;
    }
}
