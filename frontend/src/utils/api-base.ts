let workspaceOrigin: string | undefined
export function setWorkspaceOrigin(origin: string) { workspaceOrigin = origin }
export function isNimiDesktopWorkspace() { return Boolean(workspaceOrigin) }
export function getApiBaseUrl(): string {
  // LocalHub plugin patch (2026-04-29): respect vite's BASE_URL so that
  // axios calls work at `/app/weknora/` (LocalHub reverse proxy). Without
  // this · axios hits `/api/v1/...` at LocalHub root · gets 404 "Cannot
  // POST". Strip trailing slash so axios doesn't produce `/app/weknora//api/v1/...`.
  // See: plugins/weknora/patches/api-base-baseurl.patch
  if (typeof __NIMI_WEKNORA_CARRIER__ !== 'undefined' && __NIMI_WEKNORA_CARRIER__ === 'web') return location.origin
  if (workspaceOrigin) return workspaceOrigin
  const base = (import.meta.env?.BASE_URL || '/').replace(/\/+$/, '');
  return base;
}
