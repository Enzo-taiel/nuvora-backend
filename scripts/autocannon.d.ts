declare module 'autocannon' {
  interface AutocannonResult {
    requests: { total: number; average: number };
    latency: { p50: number; p99: number };
    '2xx': number;
    non2xx: number;
    errors: number;
  }

  interface AutocannonOptions {
    url: string;
    connections?: number;
    duration?: number;
    pipelining?: number;
  }

  interface AutocannonInstance {
    stop(): void;
  }

  function autocannon(
    options: AutocannonOptions,
    callback?: (error: Error | null, result: AutocannonResult) => void
  ): AutocannonInstance;

  namespace autocannon {
    function track(
      instance: AutocannonInstance,
      options?: { renderProgressBar?: boolean }
    ): void;
  }

  export default autocannon;
}
