import type {SqlError} from 'effect/sql/SqlError';
import type {PlatformError} from 'effect/PlatformError';
import {Schema} from 'effect';
import type {TestValueChanged, TestValueError} from './TestValueError.js';

export {TestValueChanged, TestValueError} from './TestValueError.js';

const Store = Schema.Literals(['cache', 'snapshot']);

const listOrNone = (names: ReadonlyArray<string>) =>
    names.length === 0 ? 'none' : names.join(', ');

/** `Test.all` needs a variant because the suite defines named variants. */
export class TestVariantRequired extends Schema.TaggedError<
    TestVariantRequired,
    {readonly brand: unique symbol}
>()('TestVariantRequired', {
    testSuiteName: Schema.String,
    variants: Schema.Array(Schema.String),
}) {
    override get message() {
        return `Choose a variant of ${this.testSuiteName}. Variants: ${listOrNone(this.variants)}.`;
    }
}

export class TestVariantNotFound extends Schema.TaggedError<
    TestVariantNotFound,
    {readonly brand: unique symbol}
>()('TestVariantNotFound', {
    testSuiteName: Schema.String,
    variant: Schema.String,
    variants: Schema.Array(Schema.String),
}) {
    override get message() {
        return `${this.testSuiteName} has no variant ${JSON.stringify(this.variant)}. Variants: ${listOrNone(this.variants)}.`;
    }
}

/** The cache has no attempt of this suite and variant. */
export class TestRunNotCached extends Schema.TaggedError<
    TestRunNotCached,
    {readonly brand: unique symbol}
>()('TestRunNotCached', {
    testSuiteName: Schema.String,
    variant: Schema.String,
}) {
    override get message() {
        return `${this.testSuiteName} / ${this.variant} has no cached results.`;
    }
}

/** This operation requires a complete cached attempt or committed snapshot. */
export class TestRunIncomplete extends Schema.TaggedError<
    TestRunIncomplete,
    {readonly brand: unique symbol}
>()('TestRunIncomplete', {
    testSuiteName: Schema.String,
    testRunId: Schema.Int,
    variant: Schema.String,
    state: Schema.Literals(['Running', 'Failed']),
}) {
    override get message() {
        const run = `Run ${this.testRunId} of ${this.testSuiteName} / ${this.variant}`;
        return this.state === 'Failed'
            ? `${run} failed before it finished.`
            : `${run} has not finished. It is still running, or its process stopped.`;
    }
}

/** No run has this ID in the store. */
export class TestRunNotFound extends Schema.TaggedError<
    TestRunNotFound,
    {readonly brand: unique symbol}
>()('TestRunNotFound', {testRunId: Schema.Int, store: Store}) {
    override get message() {
        return `There is no ${this.store === 'cache' ? 'cached' : 'saved'} run with ID ${this.testRunId}.`;
    }
}

/**
 * The cached attempt is gone. Usually another execution of the same suite and
 * variant replaced it.
 */
export class TestRunReplaced extends Schema.TaggedError<
    TestRunReplaced,
    {readonly brand: unique symbol}
>()('TestRunReplaced', {
    testSuiteName: Schema.String,
    variant: Schema.String,
    testRunId: Schema.Int,
}) {
    override get message() {
        return `Cached run ${this.testRunId} of ${this.testSuiteName} / ${this.variant} was replaced or removed. Another command may have started a new run of this variant.`;
    }
}

/** A saved run has the requested ID, but belongs to another suite or variant. */
export class TestRunMismatch extends Schema.TaggedError<
    TestRunMismatch,
    {readonly brand: unique symbol}
>()('TestRunMismatch', {
    testRunId: Schema.Int,
    testSuiteName: Schema.String,
    variant: Schema.String,
    foundTestSuiteName: Schema.String,
    foundVariant: Schema.String,
}) {
    override get message() {
        return `Saved run ${this.testRunId} belongs to ${this.foundTestSuiteName} / ${this.foundVariant}, not ${this.testSuiteName} / ${this.variant}.`;
    }
}

export class TestBaselineNotFound extends Schema.TaggedError<
    TestBaselineNotFound,
    {readonly brand: unique symbol}
>()('TestBaselineNotFound', {
    testSuiteName: Schema.String,
    variant: Schema.String,
}) {
    override get message() {
        return `${this.testSuiteName} has no saved baseline for variant ${JSON.stringify(this.variant)}.`;
    }
}

/**
 * The store uses an unsupported format. Snapshot files are left unchanged.
 * Versions are SQLite `user_version` values.
 */
export class RepositoryFormatError extends Schema.TaggedError<
    RepositoryFormatError,
    {readonly brand: unique symbol}
>()('RepositoryFormatError', {
    store: Store,
    path: Schema.String,
    foundVersion: Schema.Int,
    expectedVersion: Schema.Int,
}) {
    override get message() {
        return `tons-of-tests cannot read the ${this.store} file ${this.path}. It has an older or unknown storage format.`;
    }
}

/** A commit selects more than one run for the same suite and variant. */
export class TestRunDuplicate extends Schema.TaggedError<
    TestRunDuplicate,
    {readonly brand: unique symbol}
>()('TestRunDuplicate', {
    testSuiteName: Schema.String,
    variant: Schema.String,
}) {
    override get message() {
        return `The commit selects ${this.testSuiteName} / ${this.variant} more than once.`;
    }
}

/** Cache and snapshot paths refer to the same file; no writer has been opened. */
export class RepositoryPathConflict extends Schema.TaggedError<
    RepositoryPathConflict,
    {readonly brand: unique symbol}
>()('RepositoryPathConflict', {
    snapshotPath: Schema.String,
    cachePath: Schema.String,
}) {
    override get message() {
        return this.snapshotPath === this.cachePath
            ? `The snapshot file and the cache file are the same file: ${this.snapshotPath}.`
            : `The snapshot file ${this.snapshotPath} and the cache file ${this.cachePath} are the same file.`;
    }
}

/** A stored result belongs to an evaluation the suite no longer defines. */
export class TestEvaluationNotFound extends Schema.TaggedError<
    TestEvaluationNotFound,
    {readonly brand: unique symbol}
>()('TestEvaluationNotFound', {
    testSuiteName: Schema.String,
    evaluation: Schema.String,
    store: Store,
    testRunId: Schema.Int,
}) {
    override get message() {
        return `${this.store === 'cache' ? 'Cached' : 'Saved'} run ${this.testRunId} of ${this.testSuiteName} has results for evaluation ${JSON.stringify(this.evaluation)}. The suite no longer defines it.`;
    }
}

export type RepositoryError =
    | SqlError
    | PlatformError
    | Schema.SchemaError
    | TestValueError
    | TestValueChanged
    | TestEvaluationNotFound
    | TestRunIncomplete
    | TestRunNotFound
    | TestRunReplaced
    | TestRunMismatch
    | TestBaselineNotFound
    | RepositoryFormatError
    | RepositoryPathConflict
    | TestRunDuplicate;
