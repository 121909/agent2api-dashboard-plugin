export const DEFAULT_ADDRESS = 'http://10.1.1.1:3065'

export type GatewaySnapshot = {
  accountNamesMasked: true
  graph: import('./routes.js').RouteGraph
  fetchedAt: number | null
  cached: boolean | null
  usableKeyCount: number | null
  models: { model: string; state: string; candidates: string }[]
  accounts: {
    name: string
    provider: string
    priority: number | null
    enabled: boolean | null
    available: boolean | null
    allowRouteSkip: boolean | null
    expiresAt: number | null
    maxRpm: number | null
    maxConcurrent: number | null
    rpmWaitSeconds: number | null
    lowBalance: string
    rules: string[]
    events: { detail: string; at: number | null; resetAt: number | null; guessed: boolean }[]
  }[]
  providers: string[]
  keys: {
    label: string
    routes: string[]
    inFlight: number | null
    maxConcurrent: number | null
    usage: string[]
    limit: string
  }[]
}

export type GatewayReply = {
  address: string
  snapshot: GatewaySnapshot | null
  pause: { reason: string; resumeAt: number | null } | null
}

export type Configuration = { address: string; key: string } | { clear: true }
export type SaveResult = 'saved' | 'invalid_address' | 'invalid_key' | 'storage_error'

declare module 'orca' {
  interface PluginRequests {
    'gateway.read': { output: GatewayReply }
    'gateway.configure': { input: Configuration; output: SaveResult }
  }
}
