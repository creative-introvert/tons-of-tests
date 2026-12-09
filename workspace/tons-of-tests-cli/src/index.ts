import * as PT from '@creative-introvert/tons-of-tests';
import {Command} from 'effect/cli';
import {NodeCrypto, NodeServices, NodeRuntime} from '@effect/platform-node';
import {Effect, Layer, Option, Path, References, Schema} from 'effect';
import {Digest} from 'effect/crypto';

import type {AppConfigShape} from './Config.js';
import {commit} from './commit.js';
import {DiffNonEmpty, diff} from './diff.js';
import {isKnownFailure, reportFailure} from './errors.js';
import {summarize} from './summarize.js';
import {stats} from './stats.js';
import {runs} from './runs.js';
import {VERSION} from './version.js';

const makeCli = <I, O, T, V extends PT.Test.EvaluationsBound, S>(
    config: AppConfigShape<I, O, T, V, S>,
) =>
    Command.make('tons-of-tests').pipe(
        Command.withSubcommands([
            summarize<I, O, T, V, S>(config),
            diff<I, O, T, V, S>(config),
            commit<I, O, T, V, S>(config),
            stats<I, O, T, V, S>(config),
            runs<I, O, T, V, S>(config),
        ]),
    );

/**
 * Provide this layer once around several `effectNoDeps` calls to share their stores.
 * A `:memory:` snapshot baseline lasts until the layer closes. Separate CLI processes
 * can reuse its default disk cache, but they do not share its baseline.
 */
export const buildLayer = <I, O, T, V extends PT.Test.EvaluationsBound, S>(
    config: AppConfigShape<I, O, T, V, S>,
) =>
    Layer.provideMerge(
        Layer.unwrap(
            Effect.gen(function* () {
                const path = yield* Path.Path;
                const digest = yield* Digest.Digest;
                const workingDirectory = path.resolve('.');
                const snapshotPath =
                    config.snapshotPath === ':memory:'
                        ? ':memory:'
                        : path.resolve(workingDirectory, config.snapshotPath);
                const snapshotIdentity =
                    snapshotPath === ':memory:'
                        ? `:memory:${workingDirectory}`
                        : snapshotPath;
                const cachePath =
                    config.cachePath === ':memory:'
                        ? ':memory:'
                        : config.cachePath === undefined
                          ? path.join(
                                workingDirectory,
                                '.cache',
                                'tons-of-tests',
                                `${yield* digest.digestHex(
                                    Digest.sha256,
                                    new TextEncoder().encode(snapshotIdentity),
                                )}.sqlite`,
                            )
                          : path.resolve(workingDirectory, config.cachePath);

                return PT.TestRepository.TestRepository.layer({
                    snapshotPath,
                    cachePath,
                    snapshotIdentity,
                });
            }),
        ),
        Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layerDigest,
            NodeCrypto.layerSecureRandom,
        ),
    );

/**
 * Runs a command with platform services, `TestRepository`, and suite services
 * supplied by the caller. Use one shared `buildLayer` to keep stores across calls.
 */
export const effectNoDeps = <
    I = unknown,
    O = unknown,
    T = unknown,
    V extends PT.Test.EvaluationsBound = PT.Test.Evaluations<
        O,
        T,
        never,
        never
    >,
    S = never,
>(
    config: AppConfigShape<I, O, T, V, S>,
    args?: ReadonlyArray<string>,
) =>
    Effect.suspend(() => {
        const command = makeCli<I, O, T, V, S>(config);
        return args === undefined
            ? Command.run(command, {version: VERSION, renderErrors: false})
            : Command.runWith(command, {version: VERSION, renderErrors: false})(
                  args.slice(2),
              );
    });

/**
 * Opens the run cache and provides platform services for this call.
 * The caller must provide services required by every program, every `evaluate`,
 * and the case stream.
 * Use `effectNoDeps` with one `buildLayer` to retain an in-memory baseline across calls.
 */
export const effect = <
    I = unknown,
    O = unknown,
    T = unknown,
    V extends PT.Test.EvaluationsBound = PT.Test.Evaluations<
        O,
        T,
        never,
        never
    >,
    S = never,
>(
    config: AppConfigShape<I, O, T, V, S>,
    args?: ReadonlyArray<string>,
) =>
    effectNoDeps<I, O, T, V, S>(config, args).pipe(
        Effect.provide(buildLayer<I, O, T, V, S>(config)),
    );

/**
 * Runs suites whose programs, case stream, and `evaluate` functions need no Effect services.
 * For a suite that needs services, use `effect` and provide them there.
 */
export function run<
    I = unknown,
    O = unknown,
    T = unknown,
    V extends PT.Test.EvaluationsBound = PT.Test.Evaluations<
        O,
        T,
        never,
        never
    >,
    S = never,
>(
    config: AppConfigShape<I, O, T, V, S> & {
        testSuite: PT.Test.TestSuite<
            I,
            O,
            T,
            unknown,
            never,
            PT.Test.Evaluations<O, T, unknown, never>
        >;
    },
    args?: ReadonlyArray<string>,
): void;
export function run<I, O, T, E>(
    config: AppConfigShape<
        I,
        O,
        T,
        PT.Test.Evaluations<O, T, E, never>,
        PT.Test.TestSuite<
            I,
            O,
            T,
            E,
            never,
            PT.Test.Evaluations<O, T, E, never>
        >
    >,
    args?: ReadonlyArray<string>,
): void {
    effect<
        I,
        O,
        T,
        PT.Test.Evaluations<O, T, E, never>,
        PT.Test.TestSuite<
            I,
            O,
            T,
            E,
            never,
            PT.Test.Evaluations<O, T, E, never>
        >
    >(config, args).pipe(
        // CLI callers get exit code 1 after all variants are shown.
        // Callers of `effect` receive DiffNonEmpty in the error channel.
        Effect.catchIf(Schema.is(DiffNonEmpty), () =>
            Effect.sync(() => {
                process.exitCode = 1;
            }),
        ),
        // Callers of `effect` receive these failures unchanged.
        Effect.catchIf(isKnownFailure, error => reportFailure(error, config)),
        Effect.provideService(References.MinimumLogLevel, 'Info'),
        NodeRuntime.runMain,
    );
}

/**
 * Return the selected variant's baseline, or `null` if none is saved.
 * Reads snapshots without executing a program or creating a missing snapshot file.
 * This call opens its own layer, so a `:memory:` snapshot has no saved baseline here.
 */
export const getBaselineRun = <
    I = unknown,
    O = unknown,
    T = unknown,
    V extends PT.Test.EvaluationsBound = PT.Test.Evaluations<
        O,
        T,
        never,
        never
    >,
    S = never,
>(
    config: AppConfigShape<I, O, T, V, S>,
    variant?: string,
): Promise<PT.TestRepository.TestRun | null> =>
    Effect.gen(function* () {
        const repo = yield* PT.TestRepository.TestRepository;
        const selected = yield* PT.Test.selectVariant(
            config.testSuite,
            variant,
        );
        const baseline = yield* repo.getBaselineTestRun({
            suite: config.testSuite.name,
            variant: selected.name,
        });
        return Option.getOrNull(baseline);
    }).pipe(
        Effect.provide(buildLayer<I, O, T, V, S>(config)),
        Effect.runPromise,
    );

export {DiffNonEmpty};
export type {AppConfigShape as Config} from './Config.js';
