import routes from './workspace-routes.json' with { type: 'json' }

export const integrationId = 'io.github.nimiplatform.weknora.knowledge.v1'
export const chunkSize = 64 * 1024
export const maxBody = 50 * 1024 * 1024
export const operations = [...new Set(routes.map((row) => 'weknora.' + row[2]))]

export function workspaceRoute(method: string, pathname: string) {
  const parts = pathname.split('/')
  if (
    parts.some((s) => {
      try {
        const part = decodeURIComponent(s)
        return part === '.' || part === '..' || /[\\/\0]/.test(part)
      } catch {
        return true
      }
    })
  )
    return
  for (const [verb, template, group] of routes) {
    if (method !== verb) continue
    const fields = template.split('/')
    if (
      fields.length === parts.length &&
      fields.every((s, i) => (s.startsWith('{') ? Boolean(parts[i]) : s === parts[i]))
    )
      return 'weknora.' + group
  }
}
