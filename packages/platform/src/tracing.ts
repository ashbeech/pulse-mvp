// Concept: distributed tracing across an asynchronous pipeline. HTTP headers cannot carry the trace through an outbox
// and a stream, so the event itself does. One trace then shows a batch from ingest to browser delivery.
import { context, propagation, SpanKind, SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';

/** Tracing every batch would cost more than it tells us. One in twenty is plenty to see the shape. */
const SAMPLE_RATIO = 0.05;
const tracer = () => trace.getTracer('pulse');

/** Does nothing unless OTEL_EXPORTER_OTLP_ENDPOINT is set. Returns a function that sends what is left. */
export function startTracing(service: string, endpoint = process.env['OTEL_EXPORTER_OTLP_ENDPOINT']): () => Promise<void> {
  if (!endpoint) return async () => {};
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ 'service.name': `pulse-${service}` }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(SAMPLE_RATIO) }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }))],
  });
  provider.register();
  return () => provider.shutdown().catch(() => {});
}

/** Runs work inside a span. `traceparent` continues a trace that began in another process. */
export async function withSpan<T>(
  name: string,
  options: { traceparent?: string | undefined; kind?: SpanKind; attributes?: Record<string, string | number> },
  work: (span: Span) => Promise<T>,
): Promise<T> {
  const parent = options.traceparent ? propagation.extract(context.active(), { traceparent: options.traceparent }) : context.active();
  return tracer().startActiveSpan(name, { kind: options.kind ?? SpanKind.INTERNAL, attributes: options.attributes ?? {} }, parent, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : 'failed' });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** The current trace in W3C form, or undefined when this work is not being recorded. */
export function currentTraceparent(): string | undefined {
  if (!trace.getActiveSpan()?.isRecording()) return undefined;
  const carrier: { traceparent?: string } = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent;
}

/** Records one span for each trace present in a batch, all covering the same work. */
export async function withBatchSpans<T>(name: string, traceparents: (string | undefined)[], attributes: Record<string, string | number>, work: () => Promise<T>): Promise<T> {
  const startTime = Date.now();
  const result = await work();
  for (const traceparent of new Set(traceparents)) {
    if (!traceparent) continue;
    const parent = propagation.extract(context.active(), { traceparent });
    tracer().startSpan(name, { startTime, kind: SpanKind.CONSUMER, attributes }, parent).end();
  }
  return result;
}
