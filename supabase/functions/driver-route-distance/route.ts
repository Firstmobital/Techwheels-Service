/** Reads a Google Routes computeRoutes answer (pure; checked by scripts/driver-trip-status.harness.ts). */
export type RouteResult =
  | { status: 'done'; metres: number }
  | { status: 'failed' | 'retry'; error: string }

export function readRoute(httpStatus: number, body: unknown): RouteResult {
  const b = (body ?? {}) as { routes?: { distanceMeters?: number }[]; error?: { message?: string } }
  if (httpStatus !== 200) {
    const error = `Google ${httpStatus}: ${b.error?.message ?? 'no answer'}`
    return { status: httpStatus === 429 || httpStatus >= 500 ? 'retry' : 'failed', error }
  }
  const route = b.routes?.[0]
  if (!route) return { status: 'failed', error: 'Google found no road between the two points' }
  // Google leaves zero values out: a route without distanceMeters is 0 metres.
  return { status: 'done', metres: route.distanceMeters ?? 0 }
}
