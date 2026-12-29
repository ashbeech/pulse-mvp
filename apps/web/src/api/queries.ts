// Concept: server state belongs to TanStack Query. It handles caching, retries and refetching for data the
// browser asks for. Live data that the server pushes is kept separately, in live-store.ts.
import { keepPreviousData, QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import {
  AlertPageSchema, CurrentUserSchema, FleetHistorySchema, FleetSnapshotSchema, MachineHistorySchema,
  LabRunSchema, LabStateSchema,
  type ControllableService, type CurrentUser, type HistoryRange, type LabPoint, type LoginRequest, type StartScenario,
} from '@pulse/contracts';
import { LabSimulation } from '../features/lab/simulation.ts';
import { PUBLIC_DEMO } from '../public-demo.ts';
import { isUnauthenticated, request, RequestError } from './client.ts';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      // Trying again will not fix a bad request or an expired session.
      retry: (count, error) => count < 3 && !(error instanceof RequestError && error.status >= 400 && error.status < 429),
      retryDelay: (attempt) => Math.random() * Math.min(8_000, 500 * 2 ** attempt),
    },
  },
});

export const fetchSnapshot = () => request(FleetSnapshotSchema, '/api/fleet/snapshot');

export const useCurrentUser = () =>
  useQuery({
    queryKey: ['me'],
    queryFn: () => request(CurrentUserSchema, '/api/auth/me').catch((error: unknown) => {
      if (isUnauthenticated(error)) return null;
      throw error;
    }),
    staleTime: Infinity,
  });

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => request(CurrentUserSchema, '/api/auth/login', { method: 'POST', body }),
    onSuccess: (user) => client.setQueryData(['me'], user),
  });
}

/** Everything cached belongs to the old organisation, so it is thrown away before the new one loads. */
export const useSwitchOrganisation = () =>
  useMutation({
    mutationFn: (organisationId: string) => request(CurrentUserSchema, '/api/auth/switch', { method: 'POST', body: { organisationId } }),
    onSuccess: replaceUser,
  });

/**
 * Removes every cached response, so nothing from one account or organisation is visible to the next.
 * The `me` entry is updated in place, because the app is watching it to decide which page to show.
 */
function replaceUser(user: CurrentUser | null): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
  queryClient.setQueryData(['me'], user);
}
export const signOutLocally = () => replaceUser(null);

export const useLogout = () =>
  useMutation({
    mutationFn: () => request(z.unknown(), '/api/auth/logout', { method: 'POST' }),
    onSettled: signOutLocally,
  });

const historyOptions = { refetchInterval: 15_000, placeholderData: keepPreviousData } as const;

export const useFleetHistory = (range: HistoryRange) =>
  useQuery({ queryKey: ['fleet-history', range], queryFn: () => request(FleetHistorySchema, `/api/fleet/history?range=${range}`), ...historyOptions });

export const useMachineHistory = (machineId: string, range: HistoryRange) =>
  useQuery({
    queryKey: ['machine-history', machineId, range],
    queryFn: () => request(MachineHistorySchema, `/api/machines/${machineId}/history?range=${range}`),
    ...historyOptions,
  });

const KEEP_LAB_POINTS = 600;
/** The public demo has no Lab service, so it runs a labelled simulation in this browser and sends nothing. */
const simulation = PUBLIC_DEMO ? new LabSimulation() : null;

/** Asks once a second for new points only, and adds them to the ones already here. */
export function useLabState() {
  return useQuery({
    queryKey: ['lab'],
    queryFn: async ({ client }) => {
      const held: LabPoint[] = client.getQueryData<{ points: LabPoint[] }>(['lab'])?.points ?? [];
      const since = held.at(-1)?.at ?? 0;
      const state = simulation?.state(since) ?? await request(LabStateSchema, `/lab-api/state?since=${since}`);
      return { ...state, points: [...held, ...state.points].slice(-KEEP_LAB_POINTS), simulatedDelay: simulation?.delay };
    },
    refetchInterval: 1_000,
    staleTime: 0,
    retry: false,
    structuralSharing: false,
  });
}

function useLabMutation<T>(mutationFn: (input: T) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({ mutationFn, onSettled: () => client.invalidateQueries({ queryKey: ['lab'] }) });
}
export const useStartScenario = () => useLabMutation(async (body: StartScenario) =>
  simulation?.start(body) ?? request(LabRunSchema, '/lab-api/scenarios', { method: 'POST', body }));
export const useStartService = () =>
  useLabMutation(async (service: ControllableService) =>
    simulation ? simulation.startService(service) : request(z.unknown(), `/lab-api/services/${service}/start`, { method: 'POST', body: {} }));
export const useRestoreLab = () => useLabMutation(async (_: void) =>
  simulation ? simulation.restore() : request(z.unknown(), '/lab-api/restore', { method: 'POST', body: {} }));

export function useAlertPages(status: 'open' | 'resolved' | 'all', machineId?: string) {
  return useInfiniteQuery({
    queryKey: ['alerts', status, machineId],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ status, limit: '50' });
      if (machineId) query.set('machineId', machineId);
      if (pageParam) query.set('before', pageParam);
      return request(AlertPageSchema, `/api/alerts?${query}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextBefore,
  });
}
