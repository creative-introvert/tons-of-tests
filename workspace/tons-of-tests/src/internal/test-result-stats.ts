import {Array as A, Effect, Option, Schema} from 'effect';
import {SqlClient} from 'effect/sql';

import {Stats} from '../Classify.js';
import type {TestRepositoryShape} from '../Test.repository.js';
import {precision, recall} from './Classify.js';

const decodeName = Schema.decodeUnknownEffect(
    Schema.Tuple([Schema.Struct({name: Schema.String})]),
);
const decodeTimes = Schema.decodeUnknownEffect(
    Schema.Tuple([
        Schema.Struct({
            count: Schema.Int,
            mean: Schema.NullOr(Schema.Finite),
            min: Schema.NullOr(Schema.Finite),
            max: Schema.NullOr(Schema.Finite),
        }),
    ]),
);
const decodeMedian = Schema.decodeUnknownEffect(
    Schema.Array(Schema.Struct({timeMillis: Schema.Finite})),
);
type Collector = Parameters<Parameters<TestRepositoryShape['withStats']>[0]>[0];

export const withStats = Effect.fnUntraced(function* <A, E, R>(
    use: (collector: Collector) => Effect.Effect<A, E, R>,
    options?: {byKey: boolean},
) {
    const sql = yield* SqlClient.SqlClient;
    const [{name}] = yield* decodeName(
        yield* sql`SELECT 'tots_stats_' || lower(hex(randomblob(16))) AS name;`,
    );
    return yield* Effect.acquireUseRelease(
        sql`CREATE TEMP TABLE ${sql(name)} (
            evaluationKey TEXT NOT NULL, hashTestCase TEXT NOT NULL, timeMillis REAL NOT NULL,
            PRIMARY KEY (evaluationKey, hashTestCase)
        );`,
        () =>
            Effect.gen(function* () {
                yield* sql`CREATE INDEX ${sql(`${name}_time`)} ON ${sql(name)} (evaluationKey, timeMillis);`;
                // Evaluation keys are non-empty, so the empty key can hold the run total.
                const counts = new Map(Object.entries(Stats.empty().counts));
                const countsByKey = new Map<string, Map<string, number>>();
                const add: Collector['add'] = Effect.fnUntraced(
                    function* (results) {
                        for (
                            let offset = 0;
                            offset < results.length;
                            offset += 50
                        ) {
                            const batch = results.slice(offset, offset + 50);
                            if (!A.isReadonlyArrayNonEmpty(batch)) break;
                            const caseTimes = A.map(
                                batch,
                                ({hashTestCase, timeMillis}) => ({
                                    evaluationKey: '',
                                    hashTestCase,
                                    timeMillis,
                                }),
                            );
                            if (options?.byKey) {
                                for (const result of batch) {
                                    caseTimes.push({
                                        evaluationKey: result.key,
                                        hashTestCase: result.hashTestCase,
                                        timeMillis: result.timeMillis,
                                    });
                                }
                            }
                            yield* sql`
                                INSERT INTO ${sql(name)} ${sql.insert(caseTimes)}
                                ON CONFLICT(evaluationKey, hashTestCase) DO NOTHING;
                            `;
                            for (const {key, label} of batch) {
                                counts.set(label, (counts.get(label) ?? 0) + 1);
                                if (options?.byKey) {
                                    let group = countsByKey.get(key);
                                    if (group === undefined) {
                                        group = new Map(
                                            Object.entries(
                                                Stats.empty().counts,
                                            ),
                                        );
                                        countsByKey.set(key, group);
                                    }
                                    group.set(
                                        label,
                                        (group.get(label) ?? 0) + 1,
                                    );
                                }
                            }
                        }
                    },
                );
                const readStats = Effect.fnUntraced(function* (
                    evaluationKey: string,
                    labelCounts: ReadonlyMap<string, number>,
                ) {
                    const totals = Object.fromEntries(labelCounts);
                    const [times] = yield* decodeTimes(
                        yield* sql`
                        SELECT COUNT(*) AS count, AVG(timeMillis) AS mean,
                            MIN(timeMillis) AS min, MAX(timeMillis) AS max FROM ${sql(name)}
                        WHERE evaluationKey = ${evaluationKey};
                    `,
                    );
                    const middle =
                        times.count === 0
                            ? []
                            : yield* decodeMedian(
                                  yield* sql`
                        SELECT timeMillis FROM ${sql(name)} WHERE evaluationKey = ${evaluationKey} ORDER BY timeMillis
                        LIMIT ${2 - (times.count % 2)} OFFSET ${Math.floor((times.count - 1) / 2)};
                    `,
                              );
                    return new Stats({
                        counts: totals,
                        total: Object.values(totals).reduce(
                            (sum, n) => sum + n,
                            0,
                        ),
                        testCases: times.count,
                        precision: precision(totals),
                        recall: recall(totals),
                        timeMin: Option.fromNullishOr(times.min),
                        timeMax: Option.fromNullishOr(times.max),
                        timeMean: Option.fromNullishOr(times.mean),
                        timeMedian:
                            middle.length === 0
                                ? Option.none()
                                : Option.some(
                                      middle.reduce(
                                          (sum, row) => sum + row.timeMillis,
                                          0,
                                      ) / middle.length,
                                  ),
                    });
                });
                const statsByKey = Effect.gen(function* () {
                    const groups = new Map<string, Stats>();
                    for (const [key, labels] of countsByKey) {
                        groups.set(key, yield* readStats(key, labels));
                    }
                    return groups;
                });
                return yield* use({
                    add,
                    stats: readStats('', counts),
                    statsByKey,
                });
            }),
        () => sql`DROP TABLE ${sql(name)};`.pipe(Effect.asVoid),
    );
});
