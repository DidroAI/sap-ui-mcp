/**
 * CPU time of synchronous work, for complexity bounds. Wall clock also counts
 * the time a busy runner deschedules the test; CPU time does not. It counts
 * every thread of the process (GC and JIT too), so an idle reading can exceed
 * wall time; a quadratic regression still exceeds a bound many times over.
 */
export function cpuMs(fn: () => void): number {
  const start = process.cpuUsage();
  fn();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
}
