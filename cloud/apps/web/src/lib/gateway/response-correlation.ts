export function attachGatewayCorrelation(
  response: Response,
  correlation: { readonly requestId: string; readonly traceparent: string },
): Response {
  response.headers.set("x-hypequery-request-id", correlation.requestId);
  response.headers.set("traceparent", correlation.traceparent);
  return response;
}
