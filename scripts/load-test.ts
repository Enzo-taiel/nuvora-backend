import autocannon from 'autocannon';

const baseUrl = process.argv[2] ?? 'http://127.0.0.1:3000';
const duration = Number(process.argv[3] ?? 15);
const connections = Number(process.argv[4] ?? 50);

const paths = [
  { label: 'health', path: '/health' },
  { label: 'funcionalidades públicas', path: '/api/v1/public/features' }
];

function run(label: string, url: string) {
  return new Promise<void>((resolve, reject) => {
    console.log(`\n▶ ${label}: ${url} (${connections} conexiones, ${duration}s)`);
    const instance = autocannon(
      { url, connections, duration, pipelining: 1 },
      (error, result) => {
        if (error) return reject(error);
        console.log(
          [
            `  solicitudes: ${result.requests.total}`,
            `  RPS promedio: ${Math.round(result.requests.average)}`,
            `  latencia p50: ${result.latency.p50} ms`,
            `  latencia p99: ${result.latency.p99} ms`,
            `  2xx: ${result['2xx']}`,
            `  4xx/5xx: ${result.non2xx}`,
            `  errores de red: ${result.errors}`
          ].join('\n')
        );
        resolve();
      }
    );
    autocannon.track(instance, { renderProgressBar: false });
  });
}

try {
  for (const target of paths) {
    await run(target.label, `${baseUrl}${target.path}`);
  }
} catch (error) {
  console.error('[load:test] error:', error);
  process.exitCode = 1;
}
