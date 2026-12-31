import { once } from 'node:events'
import { createServer } from 'node:http'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createMonitor } from './gateway'
import { needsCustomProviders, parseSnapshot } from './dashboard'
import { DEFAULT_ADDRESS } from './protocol'
import * as main from './worker'

const address = 'https://gateway.example'
const key = 'example-pass'
const now = 1_800_000_000_000
const model = 'gpt-6.3-astra'
const account = { name: 'example-account', id: 'example-account', displayName: 'ABCDE',
  enabled: true, available: true, provider: 'provider-a', routingGroups: ['alpha'] }
const accounts = { accounts: [account] }
const keys = {
  keys: [{ enabled: true, inFlight: 2, key: 'another-example-pass', allowedAccounts: [account.id] }],
  modelsByProvider: { 'provider-a': [model], 'provider-b': ['other'], 'provider-c': [] },
  providers: [{ id: 'provider-a', label: 'A · Primary' }]
}

test('credential is opt-in, origin-bound, clearable, never returned and never falls back to storage', async () => {
  for (const status of ['os-keyring', 'unavailable'] as const) {
    const host = mockHost({ results: { 'secrets.protection': { status } } })
    const worker = await mountWorker(main, { host })
    const original = globalThis.fetch
    const calls: string[] = []
    try {
      globalThis.fetch = async (url, options) => {
        calls.push(String(url))
        assert.equal(options?.method, 'GET')
        assert.equal(options?.redirect, 'error')
        assert.equal(options?.credentials, 'omit')
        assert.equal(options?.body, undefined)
        assert.ok(options?.signal)
        assert.equal(new Headers(options?.headers).get('x-api-key'), key)
        const value = String(url).endsWith('/keys') ? keys : String(url).endsWith('/accounts') ? accounts : { providers: [] }
        return Response.json({ success: true, data: value })
      }
      const empty = await worker.request('gateway.read')
      assert.equal(empty.address, DEFAULT_ADDRESS)
      assert.equal(calls.length, 0)
      if (status === 'unavailable') {
        assert.equal(empty.pause?.reason, 'storage_error')
        assert.equal(await worker.request('gateway.configure', { address, key }), 'storage_error')
        assert.deepEqual(host.data().storage, {})
        assert.deepEqual(host.data().secrets, {})
        continue
      }
      assert.equal(empty.pause?.reason, 'not_configured')
      for (const invalid of ['ftp://example.com', 'http://user@example.com', 'https://example.com/?x', `${address}/api`]) {
        assert.equal(await worker.request('gateway.configure', { address: invalid, key }), 'invalid_address')
      }
      assert.equal(await worker.request('gateway.configure', { address, key: '' }), 'invalid_key')
      assert.equal(await worker.request('gateway.configure', { address, key }), 'saved')
      assert.deepEqual(host.data().storage, {})
      const result = await worker.request('gateway.read')
      assert.ok(result.snapshot?.accountNamesMasked)
      assert.ok(!JSON.stringify(result).includes(key))
      assert.equal((await worker.request('gateway.read')).snapshot?.cached, true)
      assert.deepEqual(calls, ['keys', 'accounts', 'custom-providers'].map(name => `${address}/api/${name}`))
      assert.equal(await worker.request('gateway.configure', { clear: true }), 'saved')
      assert.equal((await worker.request('gateway.read')).snapshot, null)
      assert.deepEqual(host.data().secrets, {})
    } finally {
      globalThis.fetch = original
      await worker.deactivate()
    }
  }
})

test('provider precedence, usable keys, candidates, limits and field-level privacy', () => {
  const gateway = { ...keys, keys: [
    { enabled: false }, { enabled: true, usage: { exceeded: true } }, { enabled: true, expiresAt: now },
    { ...keys.keys[0], usage: { daily: { requests: 10, unexpected: 'private' } }, usageLimit: { dailyTokens: 500 } }
  ] }
  const provider = { id: 'provider-b', name: 'B · Custom', extraBody: 'private', baseUrl: 'private',
    get headers(): never { throw new Error('unexpected access') } }
  const custom = { providers: [provider, { id: 'provider-a', name: 'ignored' }] }
  const row = { ...account, maxRpm: 100, maxConcurrent: 4, priority: 1,
    limiters: [{ type: 'rpm', threshold: 99, action: `wait ${key}` }],
    limiterGroups: [{ target: account.name, conditions: [{ metric: 'weekly', threshold: 123, window: keys.keys[0].key }] }],
    rateLimits: { [model]: { status: 429, at: now, resetAt: (now + 30_000) / 1000 } } }
  assert.equal(needsCustomProviders(accounts, gateway), true)
  assert.equal(needsCustomProviders(accounts, { ...gateway, modelsByProvider: {} }), false)
  const value = parseSnapshot({ accounts: [row] }, gateway, custom, key, now)
  assert.deepEqual(value.providers, [`A · Primary：${model}`, 'B · Custom：other', 'provider-c：—'])
  assert.equal(value.keys.length, 1)
  assert.equal(value.keys[0].label, 'Key #4')
  assert.match(value.keys[0].limit, /dailyTokens 500/)
  assert.match(value.keys[0].usage[0], /10 请求/)
  assert.equal(value.accounts[0].name, 'ABC***')
  assert.equal(value.accounts[0].events[0].resetAt, now + 30_000)
  assert.equal(value.models[0].state, '限流中')
  assert.equal(value.graph.edges.some(edge => edge.active), false)
  assert.match(value.accounts[0].rules.join(' '), /weekly · 123/)
  for (const marker of [key, account.id, account.displayName, 'private', 'ignored', 'another-example-pass']) {
    assert.equal(JSON.stringify(value).includes(marker), false)
  }
})

test('direct GET against a local stub skips optional providers and refuses redirects', async () => {
  const paths: string[] = []
  let redirect = false
  const server = createServer((request, response) => {
    paths.push(`${request.method} ${request.url}`)
    if (request.headers['x-api-key'] !== key) return response.writeHead(401).end()
    if (redirect) return response.writeHead(302, { Location: '/unexpected' }).end()
    const data = request.url === '/api/keys' ? { ...keys, modelsByProvider: { 'provider-a': [model] } } : accounts
    response.end(JSON.stringify({ data }))
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const socket = server.address()
    assert.ok(socket && typeof socket !== 'string')
    const origin = `http://127.0.0.1:${socket.port}`
    const result = await createMonitor(origin, key)()
    assert.equal(result.snapshot?.accounts[0].name, 'ABC***')
    redirect = true
    assert.equal((await createMonitor(origin, key)()).pause?.reason, 'unreachable')
    assert.deepEqual(paths, ['GET /api/keys', 'GET /api/accounts', 'GET /api/keys'])
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('only scoped in-flight allow/deny paths light up; unknown groups remain unlocated', () => {
  function graph(scope: Record<string, unknown>) {
    return parseSnapshot(accounts, { ...keys, keys: [{ enabled: true, inFlight: 3, ...scope }] }, {}, key, now).graph
  }
  assert.match(graph({}).summary[0], /Key #1 在途 3（未限定模型\/账号，无法定位到具体路由）/)
  for (const scope of [{}, { allowedModels: [] }, { allowedModels: [model], modelListMode: 'deny' },
    { allowedAccounts: ['other'] }, { allowedRoutingGroups: ['beta'] }, { allowedModels: [model], inFlight: 0 }]) {
    assert.equal(graph(scope).edges.some(edge => edge.active), false)
  }
  for (const scope of [{ allowedModels: [model] }, { allowedProviders: ['provider-b'], providerListMode: 'deny' },
    { allowedAccounts: [account.id] }, { allowedRoutingGroups: ['alpha'] }]) {
    assert.equal(graph(scope).edges.filter(edge => edge.active).length, 2)
  }
  const unknown = parseSnapshot({ accounts: [{ ...account, routingGroups: undefined }] },
    { ...keys, keys: [{ ...keys.keys[0], allowedRoutingGroups: ['alpha'] }] }, {}, key, now)
  assert.match(unknown.graph.summary[0], /路由组归属未知/)
})

test('coalesces reads, isolates optional labels, respects retry hints and recovers with fresh data', async () => {
  const original = globalThis.fetch
  let clock = now, calls = 0, status = 200
  const read = createMonitor(address, key, () => clock)
  try {
    globalThis.fetch = async url => {
      calls++
      if (status === 0) throw new DOMException(key, 'TimeoutError')
      if (status !== 200) return new Response(key, { status, headers: { 'Retry-After': '180' } })
      if (String(url).endsWith('custom-providers')) throw new Error(key)
      return Response.json(String(url).endsWith('/keys') ? keys : accounts)
    }
    const [first, second] = await Promise.all([read(), read()])
    assert.deepEqual(first, second)
    assert.equal(calls, 3)
    assert.equal(first.snapshot?.providers[1], 'provider-b：other')
    assert.equal((await read()).snapshot?.cached, true)
    clock += 60_000
    for (const [code, reason, seconds] of [[429, 'rate_limited', 180], [401, 'unauthorized', 300],
      [403, 'unauthorized', 600], [0, 'timeout', 60], [0, 'timeout', 120], [500, 'upstream_error', 60]] as const) {
      status = code
      const before: number = calls
      const reply = await read()
      assert.deepEqual(reply.pause, { reason, resumeAt: clock + seconds * 1000 })
      assert.equal(reply.snapshot?.cached, true)
      assert.equal(JSON.stringify(reply).includes(key), false)
      clock += seconds * 1000 - 1
      await read()
      assert.equal(calls, before + 1)
      clock++
    }
    status = 200
    const recovered = await read()
    assert.equal(recovered.pause, null)
    assert.equal(recovered.snapshot?.fetchedAt, clock)
  } finally {
    globalThis.fetch = original
  }
})
