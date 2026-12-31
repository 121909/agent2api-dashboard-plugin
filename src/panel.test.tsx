import { createRequire } from 'node:module'
import { Box, plugin, storage } from 'orca'
import { assert, mount, mockHost, test, type MockHost } from 'orca/testing'
import { parseSnapshot } from './dashboard'
import { mountPanel } from './panel'
import { DEFAULT_ADDRESS } from './protocol'
import { orderKey } from './routes.js'

const { parseHTML } = createRequire(import.meta.url)('linkedom') as { parseHTML(html: string): { document: Document } }

async function mountFrame(host: MockHost) {
  const { document } = parseHTML('<html><body></body></html>')
  const view = await mount({ default: () => <Box />, setup: () => mountPanel(document, { plugin, storage }) }, { host })
  const settled = async () => {
    await new Promise(resolve => setImmediate(resolve))
    await view.settled()
  }
  await settled()
  return {
    document, settled, tree: () => document.body.innerHTML, unmount: () => view.unmount(),
    async press({ text }: { text: string }) {
      const button = Array.from(document.querySelectorAll('button')).find(item => item.textContent === text)
      assert.ok(button && !button.disabled)
      button.click()
      await settled()
    }
  }
}

test('empty key prompt and password entry, failed save clears the input without echoing it', async () => {
  const host = mockHost({ requests: {
    'gateway.read': () => ({ address: DEFAULT_ADDRESS, snapshot: null, pause: { reason: 'not_configured', resumeAt: null } }),
    'gateway.configure': () => 'storage_error' as const
  } })
  const view = await mountFrame(host)
  try {
    const doc = view.document
    assert.ok(doc.querySelector('details')!.open)
    assert.match(doc.querySelector('#notice')!.textContent!, /尚未配置网关 Key/)
    assert.equal(doc.querySelector<HTMLInputElement>('#address')!.value, DEFAULT_ADDRESS)
    const secret = doc.querySelector<HTMLInputElement>('input[type=password]')!
    secret.value = 'example-pass'
    await view.press({ text: '保存并连接' })
    assert.equal(secret.value, '')
    assert.equal(view.tree().includes('example-pass'), false)
    assert.match(doc.querySelector('#message')!.textContent!, /系统密钥环不可用/)
  } finally {
    await view.unmount()
  }
})

test('gateway SVG, grouping, masking, scoped flow and saved order survive reopening the panel', async () => {
  const names = ['四个字符', 'abcxy', '157****4321', 'abcdef123456']
  const model = 'gpt-6.3-astra'
  const accounts = names.map((name, index) => ({
    id: `account-${index}`, name, provider: index === 3 ? 'other' : 'example',
    rateLimits: index === 2 ? { [model]: { resetAt: Date.now() + 60_000, status: 429 } } : {},
    lowBalance: index === 1, enabled: index !== 3, available: true
  }))
  const data = {
    modelsByProvider: { example: [model], other: ['gpt-6.1-sol'] },
    providers: [{ id: 'example', label: '示例线路' }, { id: 'other', label: '备用线路' }],
    keys: [{ enabled: false, inFlight: 0 }, { enabled: true, key: 'example-pass', inFlight: 2,
      allowedModels: [model], allowedProviders: ['example'], allowedAccounts: ['account-1'] },
      { enabled: true, inFlight: 4 }]
  }
  const read = () => ({ address: DEFAULT_ADDRESS, pause: null,
    snapshot: parseSnapshot({ accounts }, data, {}, 'example-pass', Date.now()) })
  const host = mockHost({ requests: { 'gateway.read': read } })
  const view = await mountFrame(host)
  let first = ''
  try {
    const serialized = JSON.stringify(read()) + view.tree()
    assert.equal(serialized.includes('example-pass'), false)
    assert.match(view.tree(), /Key #3 在途 4（未限定模型\/账号，无法定位到具体路由）/)
    for (const name of names.slice(1)) assert.equal(serialized.includes(name), false)
    for (const name of ['四个字符', 'abc***', '157***', 'abcdef***']) assert.ok(view.tree().includes(name))
    const doc = view.document
    assert.equal(doc.querySelectorAll('#routes details').length, 2)
    assert.match(doc.querySelector('#routes summary')!.textContent!, /示例线路 · 3 个账号 · 可用 3 · 低余额 1 · 冷却 1/)
    assert.ok(!doc.querySelector('#routes summary')!.textContent!.includes('exa***'))
    assert.ok(!doc.querySelector('#graph')!.outerHTML.includes('exa***'))
    assert.equal(doc.querySelectorAll('path.route-edge').length, 6)
    assert.equal(doc.querySelectorAll('path.flow').length, 2)
    const graph = doc.querySelector('#graph')!
    const style = graph.querySelector('style')!.textContent!
    assert.match(style, /\.route-edge \{[^}]*stroke:var\(--line\);stroke-width:1\.2/)
    assert.equal(/(?:\.route-edge|\.unavailable rect) \{[^}]*(dash|animation)/.test(style), false)
    assert.match(style, /\.unavailable rect \{fill:color-mix/)
    assert.match(style, /\.flow \{[^}]*stroke:var\(--flow\);stroke-width:3;stroke-dasharray:/)
    assert.match(style, /prefers-reduced-motion:no-preference\) \{\s*\.route-map \.flow \{animation:route-flow/)
    assert.match(style, /@keyframes route-flow .*stroke-dashoffset:-/)
    for (const label of ['实线 = 参与本路由', '蓝色流动 = 有请求在途（仅限定范围推断）', '可用', '低余额', '429 冷却', '不可用', '未知', '在途仅按限定范围 Key 的允许或拒绝名单推断，并非实际命中']) assert.ok(graph.textContent!.includes(label))
    graph.querySelectorAll('path.route-edge').forEach(edge => {
      const active = edge.classList.contains('flow')
      const marker = active ? 'flow-arrow' : 'route-arrow'
      assert.ok(graph.querySelector(`marker#${marker} polygon`))
      assert.equal(edge.getAttribute('marker-end'), `url(#${marker})`)
      assert.match(edge.querySelector('title')!.textContent!, active ? / → .*有请求在途.*Key #2 在途 2，限定模型、Provider、账号$/ : / → .*未推断到在途请求$/)
      if (!active) assert.equal(/dash|animation|flow/.test(edge.outerHTML), false)
    })
    assert.match(graph.querySelector('path.flow[data-to^="a-"] title')!.textContent!, /示例线路 → abc\*\*\*/)
    const providerLabels = Array.from(graph.querySelectorAll('[data-node^="p-"]')).map(node => node.textContent!)
    assert.ok(providerLabels.some(text => text.includes('示例线路')))
    assert.ok(providerLabels.some(text => text.includes('备用线路')))
    for (const name of names.slice(1)) assert.equal(graph.outerHTML.includes(name), false)
    const nodes = doc.querySelectorAll<SVGGElement>('[data-node^="a-"]')
    const statuses = ['candidate', 'low', 'limited', 'unavailable']
    nodes.forEach((node, index) => assert.ok(node.classList.contains(statuses[index])))
    assert.equal(doc.querySelector('path.flow[data-to^="a-"]')?.getAttribute('data-to'), nodes[1].dataset.node)
    first = nodes[0].dataset.node!
    const svg = doc.querySelector('svg')!
    svg.onkeydown!.call(svg, { target: nodes[0], key: 'ArrowDown', preventDefault() {} } as unknown as KeyboardEvent)
    await view.settled()
    const saved = host.data().storage[orderKey] as string[]
    assert.ok(saved.every(id => /^[map]-[a-z0-9]+$/.test(id)))
    assert.equal(saved.at(-3), first)
  } finally {
    await view.unmount()
  }
  data.keys[1].inFlight = 0
  const reopened = await mountFrame(host)
  try {
    assert.equal(reopened.document.querySelectorAll('path.flow').length, 0)
    assert.equal(reopened.document.querySelectorAll('[data-node^="a-"]')[1].getAttribute('data-node'), first)
    await reopened.press({ text: '恢复默认顺序' })
    assert.equal(host.data().storage[orderKey], undefined)
    assert.equal(reopened.document.querySelector('[data-node^="a-"]')?.getAttribute('data-node'), first)
  } finally {
    await reopened.unmount()
  }
})
