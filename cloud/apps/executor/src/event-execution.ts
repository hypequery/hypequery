import { createPortableSemanticExecutor, createPortableSemanticRuntime } from "@hypequery/datasets";

/**
 * RFC 0027 funnels and retention on the executor (AN-V3).
 *
 * The deployment data plane takes them through its own optional
 * `executeEventOperation` slot, so the dataset query executor never receives
 * one; without the slot it refuses them as `unsupported-capability`. The data
 * plane has already applied endpoint access, tenancy, visibility, enforced
 * constraints, the 731-day range ceiling and the row budget by the time this
 * runs; Core's portable runtime plans one parameterized `windowFunnel` or
 * retention statement over the dataset's scoped source and bounds the result
 * by the same budget (`maxResponseBytes`, deadline) a dataset query gets.
 */

type PortableRuntime = ReturnType<typeof createPortableSemanticRuntime>;
type RuntimeOptions = Parameters<typeof createPortableSemanticRuntime>[0];

export type PortableSemanticExecutor = ReturnType<typeof createPortableSemanticExecutor>;
export type PortableEventExecutor = PortableRuntime["executeEventOperation"];
/** Plans a dataset query as `execute` would, and runs nothing. */
export type PortableCompiler = PortableRuntime["compile"];

export interface PortableExecutors {
  readonly execute: PortableSemanticExecutor;
  readonly executeEventOperation: PortableEventExecutor;
  readonly compile: PortableCompiler;
}

export interface PortableExecutorFactories {
  /** Injected in tests so catalog construction can be observed directly. */
  readonly createPortableSemanticExecutor?: typeof createPortableSemanticExecutor | undefined;
  /** Injected in tests so event operations can be observed without ClickHouse. */
  readonly createPortableEventExecutor?:
    ((options: RuntimeOptions) => PortableEventExecutor) | undefined;
}

/**
 * Every operation for one pooled connection and release. Without injected
 * factories they share one portable runtime, so the release's catalog is
 * rebuilt once for dataset queries, event operations and compilation alike.
 */
export function buildPortableExecutors(
  options: RuntimeOptions,
  factories: PortableExecutorFactories = {},
): PortableExecutors {
  if (!factories.createPortableSemanticExecutor && !factories.createPortableEventExecutor) {
    const runtime = createPortableSemanticRuntime(options);
    return {
      execute: runtime.execute,
      executeEventOperation: runtime.executeEventOperation,
      compile: runtime.compile,
    };
  }
  const execute = (factories.createPortableSemanticExecutor ?? createPortableSemanticExecutor)(
    options,
  );
  let events: PortableEventExecutor | undefined;
  let compiler: PortableCompiler | undefined;
  return {
    execute,
    compile: (input) => (compiler ??= createPortableSemanticRuntime(options).compile)(input),
    // Built on first use: an injected dataset executor's tests never pay for it.
    executeEventOperation: (input) =>
      (events ??= factories.createPortableEventExecutor
        ? factories.createPortableEventExecutor(options)
        : createPortableSemanticRuntime(options).executeEventOperation)(input),
  };
}
