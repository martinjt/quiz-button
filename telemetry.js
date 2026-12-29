// Loaded with --import, before the server. Does nothing unless an OTLP endpoint is set.
import { register } from 'node:module';

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
  process.env.OTEL_SERVICE_NAME ||= 'quiz';
  process.env.OTEL_METRICS_EXPORTER ||= 'none';
  process.env.OTEL_LOGS_EXPORTER ||= 'none';
  const { NodeSDK } = await import('@opentelemetry/sdk-node');
  const { HttpInstrumentation } = await import('@opentelemetry/instrumentation-http');
  const sdk = new NodeSDK({
    instrumentations: [new HttpInstrumentation({
      ignoreIncomingRequestHook: (req) => req.url === '/healthz',
      disableOutgoingRequestInstrumentation: true,
    })],
  });
  sdk.start();
  // The server calls this on its way out, so the last spans are not lost.
  globalThis.flushTelemetry = () => sdk.shutdown().catch(() => {});
}
