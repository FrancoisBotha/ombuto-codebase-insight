// Fixture (XLAP-018, labelling round 1): TypeScript look-alikes that must
// stay silent.
import * as fs from 'fs/promises';

// promise-chain-handled: `.catch` on a modelled async API (LibreChat's
// temp-file cleanup in a finally block).
export const extractText = async (tempPath: string): Promise<string | null> => {
  try {
    return await fs.readFile(tempPath, 'utf8');
  } finally {
    fs.unlink(tempPath).catch(() => {});
  }
};

// callee-catches-errors: a JHipster-style component setup whose retrieve
// helper reports its own errors.
export function setup(route: { params: { teamId?: string } }, service: { find(id: string): Promise<unknown> }, alerts: { show(e: unknown): void }) {
  let team: unknown = null;
  const retrieveTeam = async (teamId: string) => {
    try {
      team = await service.find(teamId);
    } catch (error) {
      alerts.show(error);
    }
  };

  if (route.params?.teamId) {
    retrieveTeam(route.params.teamId);
  }
  return { team: () => team };
}

// invalidate-queries-never-rejects: React Query's invalidateQueries resolves
// even when the refetch fails, so the combined promise never rejects
// (LibreChat's MCP server manager).
export function onCancelled(queryClient: { invalidateQueries(key: unknown[]): Promise<void> }) {
  Promise.all([
    queryClient.invalidateQueries(['mcpServers']),
    queryClient.invalidateQueries(['mcpTools']),
  ]);
}
