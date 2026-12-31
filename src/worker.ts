import type { OrcaWorkerApi } from 'orca/worker'
import { createMonitor } from './gateway'
import { DEFAULT_ADDRESS, type Configuration, type GatewayReply, type SaveResult } from './protocol'

const credentialId = 'gatewayCredentials'

function origin(value: unknown) {
  if (typeof value !== 'string' || !/^https?:\/\/[^\s/@?#\\]+\/?$/i.test(value.trim())) return null
  try {
    return new URL(value.trim()).origin
  } catch {
    return null
  }
}

function validKey(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{1,4096}$/.test(value)
}

export default function activate(orca: OrcaWorkerApi) {
  let monitor: ReturnType<typeof createMonitor> | undefined
  const protectedStorage = async () => orca.host.has('secrets.protection') &&
    (await orca.host.call('secrets.protection')).status === 'os-keyring'

  async function read(): Promise<GatewayReply> {
    if (monitor) return monitor()
    const unavailable = (reason: string) => ({ address: DEFAULT_ADDRESS, snapshot: null, pause: { reason, resumeAt: null } })
    try {
      if (!await protectedStorage()) return unavailable('storage_error')
      const stored = await orca.secrets.get(credentialId)
      if (!stored) return unavailable('not_configured')
      const saved = JSON.parse(stored)
      const address = origin(saved?.address)
      if (!address || !validKey(saved?.key)) return unavailable('not_configured')
      monitor = createMonitor(address, saved.key)
      return monitor()
    } catch {
      return unavailable('storage_error')
    }
  }

  async function configure(input: Configuration): Promise<SaveResult> {
    if (!input || typeof input !== 'object') return 'invalid_address'
    try {
      if (!await protectedStorage()) return 'storage_error'
      if ('clear' in input && input.clear === true) {
        await orca.secrets.delete(credentialId)
      } else {
        const address = 'address' in input && origin(input.address)
        if (!address) return 'invalid_address'
        if (!('key' in input) || !validKey(input.key)) return 'invalid_key'
        await orca.secrets.set(credentialId, JSON.stringify({ address, key: input.key }))
      }
      monitor = undefined
      return 'saved'
    } catch {
      return 'storage_error'
    }
  }

  let queue = Promise.resolve()
  function run<Result>(action: () => Promise<Result>) {
    const result = queue.then(action)
    queue = result.then(() => {}, () => {})
    return result
  }
  orca.panels.handle('gateway.read', () => run(read))
  orca.panels.handle('gateway.configure', input => run(() => configure(input)))
}
