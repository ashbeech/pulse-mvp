// Concept: fixed load profiles. A comparison is only fair if both runs use the same connections, time and requests,
// so the profile is code and the browser cannot change it.
export type LoadProfile = {
  connections: number;
  seconds: number;
  path: string;
  /** Runs alongside, to check that essential reads still work. */
  essentialPath: string | null;
};

export const PROFILES = {
  /** Many people opening the same page: every request asks for the same expensive result. */
  stampede: { connections: 200, seconds: 10, path: '/api/fleet/history?range=15m', essentialPath: null },
  /** The same query with the cache and coalescing off, which stands for a load they cannot absorb. Admission control stays on. */
  overload: {
    connections: 200,
    seconds: 15,
    path: '/api/fleet/history?range=15m',
    essentialPath: '/api/fleet/snapshot',
  },
} satisfies Record<string, LoadProfile>;
