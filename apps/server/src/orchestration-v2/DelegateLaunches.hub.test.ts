import {
  ProviderThreadId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";

const instanceId = ProviderInstanceId.make("codex");
const parentId = ThreadId.make("parent-codex-hub");
const providerThreadId = ProviderThreadId.make("provider-thread:codex:hub-test");

const makeProxiedCodexProvider = (checkedAt: string): ServerProvider =>
  ({
    provider: "codex",
    driver: "codex",
    instanceId,
    enabled: true,
    installed: true,
    status: "ready",
    version: "0.177.1",
    checkedAt,
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported" },
    },
    models: [{ slug: "gpt-6.3-astra", name: "GPT-6.3-Astra", isCustom: false }],
    slashCommands: [],
    skills: [],
  }) as unknown as ServerProvider;

const makeHubSnapshot = (
  checkedAt: string,
  accounts: ReadonlyArray<{
    readonly id: string;
    readonly weeklyUsed: number;
    readonly resetsAt: string;
  }>,
): UsageLimitSourceSnapshot =>
  ({
    id: UsageLimitSourceId.make("cliproxy_local"),
    kind: "cliproxy",
    label: "Local Codex account pool",
    origin: "http://127.0.0.1:8317",
    checkedAt,
    status: "ready",
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: "codex",
      label: account.id,
      email: account.id,
      models: ["gpt-6.3-astra"],
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            kind: "weekly",
            usedPercent: account.weeklyUsed,
            resetsAt: account.resetsAt,
          },
        ],
      },
    })),
  }) as unknown as UsageLimitSourceSnapshot;

it.effect(
  "releases a proxied Codex delegate quota hold when UsageLimitSources reports an available pool account",
  () =>
    Effect.gen(function* () {
      const start = yield* DateTime.now;
      const startIso = DateTime.formatIso(start);
      const twoDaysLater = DateTime.formatIso(DateTime.add(start, { hours: 48 }));
      const provider = makeProxiedCodexProvider(startIso);

      const hubRef = yield* Ref.make<ReadonlyArray<UsageLimitSourceSnapshot>>([
        makeHubSnapshot(startIso, [
          { id: "acct1@example.com", weeklyUsed: 100, resetsAt: twoDaysLater },
          { id: "acct2@example.com", weeklyUsed: 100, resetsAt: twoDaysLater },
        ]),
      ]);
      const hubChanges = yield* PubSub.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();

      const providerRegistryLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([provider]),
        refresh: () => Effect.succeed([provider]),
        streamChanges: Stream.empty,
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

      const usageSourcesLayer = Layer.succeed(UsageLimitSources.UsageLimitSources, {
        current: Ref.get(hubRef),
        refresh: Effect.void,
        consumeResetCredit: () => Effect.die("unused"),
        streamChanges: Stream.unwrap(
          Effect.map(PubSub.subscribe(hubChanges), (sub) => Stream.fromSubscription(sub)),
        ),
      } as unknown as UsageLimitSources.UsageLimitSources["Service"]);

      const launchesLayer = DelegateLaunches.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProviderInstanceRegistry.layerEmpty,
            providerRegistryLayer,
            usageSourcesLayer,
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const launches = yield* DelegateLaunches.DelegateLaunches;
        yield* launches.observe(
          instanceId,
          {
            id: TurnItemId.make("codex-limit"),
            providerThreadId,
            startedAt: start,
            updatedAt: start,
            status: "failed",
            failure: {
              class: "usage_limit",
              code: "usageLimitExceeded",
              message: "429 Too Many Requests",
              retryable: false,
              resetAt: twoDaysLater,
            },
          },
          { timedRetries: new Map(), model: "gpt-6.3-astra" },
        );

        let admitted = false;
        const waiter = yield* launches
          .acquire(
            instanceId,
            parentId,
            RunAttemptId.make("attempt-1"),
            { capacity: 2, release: Effect.void },
            "gpt-6.3-astra",
          )
          .pipe(
            Effect.flatMap((admission) => admission.valid),
            Effect.tap((ok) =>
              Effect.sync(() => {
                admitted = ok;
              }),
            ),
            Effect.scoped,
            Effect.forkScoped,
          );

        // Still blocked while both pool accounts are at 100%.
        yield* TestClock.adjust("5 seconds");
        assert.isFalse(admitted);

        // Advance clock and publish a fresh hub poll where one account has refilled.
        yield* TestClock.adjust("1 minute");
        const refilledAt = DateTime.formatIso(yield* DateTime.now);
        const refilled = [
          makeHubSnapshot(refilledAt, [
            { id: "acct1@example.com", weeklyUsed: 1, resetsAt: twoDaysLater },
            { id: "acct2@example.com", weeklyUsed: 100, resetsAt: twoDaysLater },
          ]),
        ];
        yield* Ref.set(hubRef, refilled);
        yield* PubSub.publish(hubChanges, refilled);

        yield* TestClock.adjust("1 second");
        const ok = yield* Fiber.join(waiter);
        assert.isTrue(ok);
        assert.isTrue(admitted);
      }).pipe(Effect.provide(launchesLayer));
    }),
);
