import * as PT from '@creative-introvert/tons-of-tests';
import {Flag} from 'effect/cli';
import {Effect, Option, Schema, SchemaTransformation} from 'effect';

export const cached = Flag.Boolean('cached').pipe(
    Flag.withDefault(false),
    Flag.withDescription(
        'Reuse each variant’s latest cached run if complete, even after code changes. Rerun missing, running, or failed cached runs.',
    ),
);

const VariantId = Schema.String.check(
    Schema.isNonEmpty(),
    Schema.makeFilter(
        value => !value.includes(',') && !value.startsWith('run:'),
        {message: 'A variant cannot contain a comma or start with run:.'},
    ),
);

export const variant = Flag.String('variant').pipe(
    Flag.withSchema(VariantId),
    Flag.optional,
    Flag.withDescription(
        'Select one variant by ID. By default, select every configured variant in declaration order. A single program uses default.',
    ),
);

export const groupBy = Flag.Literals('group-by', ['tag', 'tag-set']).pipe(
    Flag.optional,
    Flag.withDescription(
        'Split STATS rows by case tag and add (all) and (untagged) rows. tag: one row per tag; a case with several tags counts in each. tag-set: one row per exact set of tags. Filters apply first. RESULTS rows are not grouped.',
    ),
);

const ExactRunReference = Schema.String.check(
    Schema.makeFilter(
        value =>
            /^run:[1-9]\d*$/.test(value) &&
            Number.isSafeInteger(Number(value.slice(4))),
        {message: 'Use run:<positive integer> for a snapshot.'},
    ),
).pipe(
    Schema.decodeTo(
        Schema.TaggedStruct('Run', {id: Schema.Int}),
        SchemaTransformation.transform({
            decode: value => ({
                _tag: 'Run' as const,
                id: Number(value.slice(4)),
            }),
            encode: value => `run:${value.id}`,
        }),
    ),
);

const BaselineReference = VariantId.pipe(
    Schema.decodeTo(
        Schema.TaggedStruct('Baseline', {variant: Schema.String}),
        SchemaTransformation.transform({
            decode: value => ({_tag: 'Baseline' as const, variant: value}),
            encode: value => value.variant,
        }),
    ),
);

export const RunReference = Schema.Union([
    ExactRunReference,
    BaselineReference,
]);
export type RunReference = typeof RunReference.Type;

export const exactRun = Flag.String('run').pipe(
    Flag.withSchema(ExactRunReference),
    Flag.optional,
    Flag.withDescription(
        'Restore a snapshot from this suite as its variant’s baseline, for example run:17. Cannot be combined with --variant.',
    ),
);

export class InvalidCommandOptions extends Schema.TaggedError<
    InvalidCommandOptions,
    {readonly brand: unique symbol}
>()('InvalidCommandOptions', {message: Schema.String}) {}

const CommaSeparatedStringsSchema = Schema.String.pipe(
    Schema.decodeTo(
        Schema.Array(Schema.String),
        SchemaTransformation.transform({
            decode: (s): readonly string[] =>
                s.length === 0 ? [] : s.split(','),
            encode: xs => xs.join(','),
        }),
    ),
);

const LabelSchema = Schema.String.pipe(
    Schema.decodeTo(
        Schema.Array(Schema.String),
        SchemaTransformation.transform({
            decode: (s): readonly string[] => s.split(','),
            encode: xs => xs.join(','),
        }),
    ),
    Schema.decodeTo(Schema.Array(PT.Label.LabelSchema)),
);

const evaluations = Flag.String('evaluations').pipe(
    Flag.withSchema(CommaSeparatedStringsSchema),
    Flag.optional,
    Flag.withDescription(
        'Show results and stats of the listed evaluations only (comma-separated).',
    ),
);
const orTags = Flag.String('tags').pipe(
    Flag.withSchema(CommaSeparatedStringsSchema),
    Flag.optional,
    Flag.withDescription(
        'Show results from cases with any listed tag (comma-separated).',
    ),
);
const andTags = Flag.String('all-tags').pipe(
    Flag.withSchema(CommaSeparatedStringsSchema),
    Flag.optional,
    Flag.withDescription(
        'Show results from cases with every listed tag (comma-separated).',
    ),
);

/** Filters for aggregates. They ignore `--labels`. */
export const aggregateFilterFlags = {evaluations, orTags, andTags};

export const resultFilterFlags = {
    ...aggregateFilterFlags,
    labels: Flag.String('labels').pipe(
        Flag.withSchema(LabelSchema),
        Flag.optional,
        Flag.withDescription(
            'Show results with any listed built-in or custom label, such as TP,failure-timeout. Names are exact and separated by commas. Diff uses the to side when present and the from side for removed rows. Aggregates ignore this filter.',
        ),
    ),
};

export type ResultFilters = {
    evaluations?: Option.Option<readonly string[]>;
    labels?: Option.Option<readonly PT.Label.Label[]>;
    orTags?: Option.Option<readonly string[]>;
    andTags?: Option.Option<readonly string[]>;
};

export const matchesFilters = (
    result: Pick<PT.Test.TestResult, 'evaluation' | 'label' | 'tags'>,
    {
        evaluations = Option.none(),
        labels = Option.none(),
        orTags = Option.none(),
        andTags = Option.none(),
    }: ResultFilters,
): boolean =>
    (Option.isNone(evaluations) ||
        evaluations.value.includes(result.evaluation)) &&
    (Option.isNone(labels) || labels.value.includes(result.label)) &&
    (Option.isNone(orTags) ||
        result.tags.some(tag => orTags.value.includes(tag))) &&
    (Option.isNone(andTags) ||
        andTags.value.every(tag => result.tags.includes(tag)));

/** Fails before anything runs when `--evaluations` names an evaluation the suite does not define. */
export const requireEvaluations = (
    suite: {readonly name: string; readonly evaluations: object},
    evaluations: Option.Option<readonly string[]> = Option.none(),
): Effect.Effect<void, InvalidCommandOptions> => {
    const unknown = Option.match(evaluations, {
        onNone: () => [],
        onSome: names =>
            names.filter(name => !Object.hasOwn(suite.evaluations, name)),
    });
    return unknown.length === 0
        ? Effect.void
        : Effect.fail(
              new InvalidCommandOptions({
                  message: `${suite.name} has no evaluation ${unknown.map(name => JSON.stringify(name)).join(', ')}. Evaluations: ${Object.keys(suite.evaluations).join(', ')}.`,
              }),
          );
};

/** Keeps the stats of the evaluations that `--evaluations` selects. */
export const selectStats = (
    stats: ReadonlyArray<PT.Test.EvaluationStats>,
    evaluations: Option.Option<readonly string[]> = Option.none(),
): ReadonlyArray<PT.Test.EvaluationStats> =>
    Option.isNone(evaluations)
        ? stats
        : stats.filter(({evaluation}) =>
              evaluations.value.includes(evaluation),
          );
