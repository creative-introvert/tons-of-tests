import type {SqlError} from 'effect/sql/SqlError';
import type {PlatformError} from 'effect/PlatformError';
import {Schema} from 'effect';
import type {TestValueChanged, TestValueError} from './TestValueError.js';

export {TestValueChanged, TestValueError} from './TestValueError.js';

const Store = Schema.Literals(['cache', 'snapshot']);

const listOrNone = (names: ReadonlyArray<string>) =>
    names.length === 0 ? 'none' : names.join(', ');

/** `Test.execute` needs a variant because the suite defines named variants. */
export class TestVariantRequired extends Schema.TaggedError<
    TestVariantRequired,
    {readonly brand: unique symbol}
>()('TestVariantRequired', {
    suite: Schema.String,
    variants: Schema.Array(Schema.String),
}) {
    override get message() {
        return `Choose a variant of ${this.suite}. Variants: ${listOrNone(this.variants)}.`;
    }
}

export class TestVariantNotFound extends Schema.TaggedError<
    TestVariantNotFound,
    {readonly brand: unique symbol}
>()('TestVariantNotFound', {
    suite: Schema.String,
    variant: Schema.String,
    variants: Schema.Array(Schema.String),
}) {
    override get message() {
        return `${this.suite} has no variant ${JSON.stringify(this.variant)}. Variants: ${listOrNone(this.variants)}.`;
    }
}

/** The cache has no run of this suite and variant. */
export class TestRunNotCached extends Schema.TaggedError<
    TestRunNotCached,
    {readonly brand: unique symbol}
>()('TestRunNotCached', {
    suite: Schema.String,
    variant: Schema.String,
}) {
    override get message() {
        return `${this.suite} / ${this.variant} has no cached results.`;
    }
}

/** This operation requires a complete cached run or snapshot. */
export class TestRunIncomplete extends Schema.TaggedError<
    TestRunIncomplete,
    {readonly brand: unique symbol}
>()('TestRunIncomplete', {
    suite: Schema.String,
    runId: Schema.Int,
    variant: Schema.String,
    state: Schema.Literals(['Running', 'Failed']),
}) {
    override get message() {
        const run = `Run ${this.runId} of ${this.suite} / ${this.variant}`;
        return this.state === 'Failed'
            ? `${run} failed before it finished.`
            : `${run} has not finished. It is still running, or its process stopped.`;
    }
}

/** No run has this ID in the store. */
export class TestRunNotFound extends Schema.TaggedError<
    TestRunNotFound,
    {readonly brand: unique symbol}
>()('TestRunNotFound', {runId: Schema.Int, store: Store}) {
    override get message() {
        return this.store === 'cache'
            ? `There is no cached run with ID ${this.runId}.`
            : `There is no snapshot with ID ${this.runId}.`;
    }
}

/**
 * The cached run is gone. Usually another execution of the same suite and
 * variant replaced it.
 */
export class TestRunReplaced extends Schema.TaggedError<
    TestRunReplaced,
    {readonly brand: unique symbol}
>()('TestRunReplaced', {
    suite: Schema.String,
    variant: Schema.String,
    runId: Schema.Int,
}) {
    override get message() {
        return `Cached run ${this.runId} of ${this.suite} / ${this.variant} was replaced or removed. Another command may have started a new run of this variant.`;
    }
}

/** A snapshot has the requested ID, but belongs to another suite or variant. */
export class TestRunMismatch extends Schema.TaggedError<
    TestRunMismatch,
    {readonly brand: unique symbol}
>()('TestRunMismatch', {
    runId: Schema.Int,
    suite: Schema.String,
    variant: Schema.String,
    foundSuite: Schema.String,
    foundVariant: Schema.String,
}) {
    override get message() {
        return `Snapshot ${this.runId} belongs to ${this.foundSuite} / ${this.foundVariant}, not ${this.suite} / ${this.variant}.`;
    }
}

export class TestBaselineNotFound extends Schema.TaggedError<
    TestBaselineNotFound,
    {readonly brand: unique symbol}
>()('TestBaselineNotFound', {
    suite: Schema.String,
    variant: Schema.String,
}) {
    override get message() {
        return `${this.suite} has no baseline for variant ${JSON.stringify(this.variant)}.`;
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
    suite: Schema.String,
    variant: Schema.String,
}) {
    override get message() {
        return `The commit selects ${this.suite} / ${this.variant} more than once.`;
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
    suite: Schema.String,
    evaluation: Schema.String,
    store: Store,
    runId: Schema.Int,
}) {
    override get message() {
        return `${this.store === 'cache' ? 'Cached run' : 'Snapshot'} ${this.runId} of ${this.suite} has results for evaluation ${JSON.stringify(this.evaluation)}. The suite no longer defines it.`;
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
