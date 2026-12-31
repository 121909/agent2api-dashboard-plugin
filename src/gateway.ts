import { needsCustomProviders, object, parseSnapshot, timestamp } from './dashboard'
import type { GatewayReply, GatewaySnapshot } from './protocol'

class GatewayError extends Error {
  constructor(readonly reason: string, readonly retryAt = 0) {
    super(reason)
  }
}

const bodyLimit = 4 * 1024 * 1024

async function readJson(response: Response) {
  if (!response.body) throw new GatewayError('invalid_response')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0, content = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > bodyLimit) {
      await reader.cancel()
      throw new GatewayError('invalid_response')
    }
    content += decoder.decode(value, { stream: true })
  }
  try {
    return object(JSON.parse(content + decoder.decode()))
  } catch {
    throw new GatewayError('invalid_response')
  }
}

function retryAt(response: Response, payload: unknown, now: number) {
  const root = object(payload)
  const hints = [root, object(root?.error), object(root?.data), object(root?.detail)]
  const after = (value: unknown) => {
    if (typeof value !== 'string' && typeof value !== 'number') return 0
    const result = Number.isFinite(Number(value)) ? now + Number(value) * 1000 : Date.parse(String(value))
    return result > now && result <= 8.64e15 ? result : 0
  }
  return Math.max(after(response.headers.get('Retry-After')), after(response.headers.get('RateLimit-Reset')),
    timestamp(response.headers.get('X-RateLimit-Reset')) ?? 0,
    ...hints.flatMap(item => [after(item?.retryAfter ?? item?.retry_after),
      timestamp(item?.resetAt ?? item?.reset_at ?? item?.resume_at) ?? 0]))
}

async function readEndpoint(address: string, path: 'keys' | 'accounts' | 'custom-providers', key: string, clock: () => number) {
  const signal = AbortSignal.timeout(5000)
  try {
    const response = await fetch(`${address}/api/${path}`, {
      method: 'GET', credentials: 'omit', redirect: 'error', signal,
      headers: { Accept: 'application/json', 'x-api-key': key }
    })
    if (response.status !== 200 && response.status !== 429) {
      void response.body?.cancel().catch(() => {})
      throw new GatewayError([401, 403].includes(response.status) ? 'unauthorized' : 'upstream_error')
    }
    if (response.status === 429) {
      const payload = await readJson(response).catch(() => undefined)
      throw new GatewayError('rate_limited', retryAt(response, payload, clock()))
    }
    const root = await readJson(response)
    const error = object(root?.error)
    if ([root?.code, root?.status, error?.code, error?.status].some(code => code === 429 || code === '429')) {
      throw new GatewayError('rate_limited', retryAt(response, root, clock()))
    }
    const data = object(root?.data ?? root)
    const field = path === 'custom-providers' ? 'providers' : path
    if (!data || root?.success === false || root?.ok === false || !Array.isArray(data[field])) {
      throw new GatewayError('invalid_response')
    }
    return data
  } catch (error) {
    if (error instanceof GatewayError) throw error
    throw new GatewayError(signal.aborted || (error instanceof Error && error.name === 'TimeoutError') ? 'timeout' : 'unreachable')
  }
}

export function createMonitor(address: string, key: string, clock = Date.now) {
  let snapshot: GatewaySnapshot | null = null
  let pause: GatewayReply['pause'] = null
  let failures = 0, nextRead = 0, nextCustom = 0
  let pending: Promise<GatewayReply> | undefined

  async function refresh(): Promise<GatewayReply> {
    try {
      const keys = await readEndpoint(address, 'keys', key, clock)
      const accounts = await readEndpoint(address, 'accounts', key, clock)
      let custom = {}
      if (needsCustomProviders(accounts, keys) && clock() >= nextCustom) {
        try {
          custom = await readEndpoint(address, 'custom-providers', key, clock)
        } catch (error) {
          nextCustom = Math.max(clock() + 300_000, error instanceof GatewayError ? error.retryAt : 0)
        }
      }
      snapshot = parseSnapshot(accounts, keys, custom, key, clock())
      failures = 0
      pause = null
      nextRead = clock() + 60_000
    } catch (error) {
      const fault = error instanceof GatewayError ? error : new GatewayError('invalid_response')
      failures = pause?.reason === fault.reason ? Math.min(failures + 1, 5) : 1
      const minimum = fault.reason === 'unauthorized' ? 300_000 : 60_000
      nextRead = Math.max(fault.retryAt, clock() + Math.min(900_000, minimum * 2 ** (failures - 1)))
      pause = { reason: fault.reason, resumeAt: nextRead }
      if (snapshot) snapshot = { ...snapshot, cached: true }
    }
    return { address, snapshot, pause }
  }

  return async (): Promise<GatewayReply> => {
    if (clock() < nextRead) return { address, pause, snapshot: snapshot && { ...snapshot, cached: true } }
    pending ??= refresh().finally(() => { pending = undefined })
    return pending
  }
}
