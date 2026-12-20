// A colon cannot occur in a passwd username. Keep host workspace keys intact.
export const containerKey = (runtime: string, id: string) => `container:${runtime}:${id}`;
export const isContainerKey = (key: string) => key.startsWith('container:');

export function filesBase(key: string): string {
  if (!isContainerKey(key)) return '/api/files';
  const match = /^container:([a-zA-Z0-9_-]+):([a-f0-9]{64})$/.exec(key);
  // Malformed links and stale state must never fall back to a host request.
  if (!match) return '/api/containers/invalid/invalid/files';
  return `/api/containers/${match[1]}/${match[2]}/files`;
}
