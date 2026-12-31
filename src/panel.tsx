import type { OrcaFrameApi } from 'orca/frame'
import { DEFAULT_ADDRESS, type GatewaySnapshot, type GatewayReply } from './protocol'
import { accountGroups, escapeHtml as esc, orderKey, renderGraph } from './routes.js'

const gatewayWarnings = new Map([
  ['unauthorized', '网关认证失败（401/403）'], ['rate_limited', '网关请求限流（429）'],
  ['not_configured', '尚未配置网关 Key，请在网关设置中填写。'], ['upstream_error', '网关上游错误'],
  ['storage_error', '系统密钥环不可用，无法安全读写网关 Key。'], ['timeout', '网关请求超时'],
  ['invalid_address', '请输入 HTTP(S) 网关地址，不含路径、用户信息和参数。'],
  ['invalid_key', '请填写有效的网关 Key，不含空格和前缀。'],
  ['invalid_response', '网关响应异常'], ['unreachable', '网关暂不可用']
])
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false })
const template = `<style>
  :root {--card:#20232b;--muted:#abb3c3;--border:#414653;--accent:#68a7ff;color-scheme:dark}
  :root.light {--card:#fff;--muted:#586173;--border:#d6dce6;--accent:#1468cd;color-scheme:light}
  * {box-sizing:border-box}
  body {margin:0;padding:12px;font:13px/1.55 system-ui,sans-serif;color:var(--orca-foreground,CanvasText);overflow-wrap:anywhere}
  h1 {margin:0;font-size:17px;letter-spacing:-.3px}
  #notice:not(:empty) {margin:10px 0;padding:8px 10px;border-left:3px solid currentColor;background:color-mix(in srgb,currentColor 8%,transparent)}
  #settings {padding:10px 12px;margin:12px 0}
  #settings label {margin:10px 0}
  #save {background:var(--accent);color:var(--card);font-weight:600;border-color:transparent}
  #settings input {padding:7px 8px}
  .route-map {padding:8px;border-radius:8px;border:1px solid var(--border)}
  h2 {font-size:14px;margin:12px 0 5px}
  p {margin:4px 0}
  .row {display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap}
  .card,details {padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--card);margin:6px 0}
  summary,button,input[type=checkbox] {cursor:pointer}
  summary {font-weight:600}
  details .card {border-width:1px 0 0;border-radius:0;padding:7px 0}
  .muted,small,.card,summary {font-size:12px}
  .muted,small {color:var(--muted)}
  .warning {color:#dc9318}.success {color:#18aa79}.danger {color:#ed596a}
  .badge {background:color-mix(in srgb,currentColor 11%,transparent);padding:1px 6px;border-radius:6px;font-size:12px}
  button,input {font:inherit;color:inherit;border-radius:6px;background:var(--card);border:1px solid var(--border);padding:4px 8px}
  button:hover {border-color:var(--accent)} button:disabled {opacity:.55;cursor:default}
  label {display:block;margin:4px 0}
  input:not([type=checkbox]) {width:100%;margin-top:4px}
</style>
<header class="row"><h1>agent2api 网关</h1><button id="refresh">刷新</button></header>
<div class="row muted"><span>路由与限流 · 只读</span><label><input id="auto" type="checkbox" checked> 每分钟刷新</label></div>
<div id="notice" class="warning" role="status">正在读取网关…</div>
<details id="settings"><summary>网关设置</summary>
  <label>网关地址<input id="address" type="url" maxlength="2048" spellcheck="false" value="${DEFAULT_ADDRESS}"></label>
  <label>网关 Key<input id="secret" aria-label="网关 Key" type="password" autocomplete="off" maxlength="4096" placeholder="仅填写 Key，不加前缀"></label>
  <p class="muted">Key 具备管理员权限，由系统密钥环保护。HTTP 为明文传输，请仅连接可信网关。更换地址需重新填写 Key。</p>
  <div class="row"><button id="save">保存并连接</button><button id="clear" hidden>清除凭据</button></div>
  <p id="message" role="status" class="warning"></p>
</details>
<div id="updated" class="muted"></div><div id="graph"></div><section id="routes"></section>`

const time = (value: number | null) => value == null ? '—' : dateFormat.format(value)
const flag = (value: boolean | null) => value === null ? '—' : value ? '是' : '否'
const limit = (value: number | null) => value === 0 ? '未设' : value ?? '—'
const badge = (label: string, tone = 'neutral') => `<span class="badge ${tone}">${esc(label)}</span>`
function accountCard(account: GatewaySnapshot['accounts'][number]) {
  return `<article class="card"><div class="row"><b>${esc(account.name)}</b>${badge(`可用 ${flag(account.available)}`, account.available === false ? 'danger' : account.available ? 'success' : 'neutral')}</div>
    <p>${esc(account.provider)} · 优先级 ${account.priority ?? '—'}</p>
    <b>RPM ${limit(account.maxRpm)} · 并发 ${limit(account.maxConcurrent)} · 排队 ${account.rpmWaitSeconds ?? '—'} 秒</b>
    <p class="muted">启用 ${flag(account.enabled)} · 可跳过 ${flag(account.allowRouteSkip)} · 低余额 ${esc(account.lowBalance)}</p>
    <small>到期 ${time(account.expiresAt)}</small><p>限流规则：${esc(account.rules.join('；') || '—')}</p>
    <b>近期 429${account.events.length ? '' : '：—'}</b>
    ${account.events.map(event => `<p>${esc(event.detail)}</p><small>${time(event.at)} → ${time(event.resetAt)}${event.guessed ? '（估计）' : ''}</small>`).join('')}</article>`
}

function routes(value: GatewaySnapshot, closed: Set<string>) {
  const lines = (values: string[]) => values.map(text => `<p>${esc(text)}</p>`).join('')
  return `<div class="card"><b>模型路由 · 候选账号</b>
    ${value.models.map(model => `<p><b>${esc(model.model)}</b> ${badge(model.state === '候选' ? '有候选账号' : model.state, model.state === '候选' ? 'success' : model.state === '限流中' ? 'warning' : 'neutral')}</p><p>${esc(model.candidates)}</p>`).join('') || '—'}</div>
    <h2>上游账号与限流</h2>
    ${accountGroups(value.graph, value.accounts).map(group => `<details data-group="${group.id}" ${closed.has(group.id) ? '' : 'open'}><summary title="${esc(group.title)}">${esc(group.title)}</summary>${group.accounts.map(accountCard).join('')}</details>`).join('') || '—'}
    <h2>模型路由与可用 Key</h2>${lines(value.providers)}
    ${value.keys.map(entry => `<div class="card"><b>${esc(entry.label)} · 在途 / 并发 ${entry.inFlight ?? '—'} / ${limit(entry.maxConcurrent)}</b>
    ${lines(entry.routes)}<p class="muted">用量：${esc(entry.usage.join('；') || '—')}</p><small>上限：${esc(entry.limit)}</small></div>`).join('') || '—'}`
}

export function mountPanel(doc: Document, { plugin, storage }: Pick<OrcaFrameApi, 'plugin' | 'storage'>) {
  doc.body.innerHTML = template
  const get = (id: string) => doc.getElementById(id)!
  const input = (id: string) => get(id) as HTMLInputElement
  const controller = new AbortController()
  const { signal } = controller
  let gateway: GatewayReply | null = null
  let order: unknown = []
  let busy = false
  const settings = get('settings') as HTMLDetailsElement

  function saveOrder(next: string[]) {
    order = next
    const saved = next.length ? storage.set(orderKey, next) : storage.delete(orderKey)
    void saved.catch(() => { get('notice').textContent = '无法保存排序，仅本次有效。' })
  }

  function display(reply: GatewayReply) {
    const previous = gateway
    gateway = reply
    const { snapshot: value, pause } = reply
    if (previous?.address !== reply.address) input('address').value = reply.address
    const missing = pause?.reason === 'not_configured' || pause?.reason === 'storage_error'
    get('clear').hidden = missing
    if (missing || pause?.reason === 'unauthorized') settings.open = true
    const retry = pause?.resumeAt ? ` · 退避至 ${time(pause.resumeAt)}` : ''
    get('notice').textContent = pause ? `${gatewayWarnings.get(pause.reason) ?? '网关暂不可用'}${retry}${value ? ' · 显示上次成功快照' : ''}` : ''
    if (!value) {
      for (const id of ['updated', 'graph', 'routes']) get(id).replaceChildren()
      return
    }
    get('updated').textContent = `${value.accounts.length} 个账号 · ${value.usableKeyCount ?? '—'} 个可用 Key · ${time(value.fetchedAt)}${value.cached ? ' · 缓存' : ''}`
    if (value.fetchedAt != null && previous?.snapshot?.fetchedAt === value.fetchedAt) return
    try {
      const closed = new Set(Array.from(get('routes').querySelectorAll('details:not([open])'), item => item.getAttribute('data-group')!))
      get('routes').innerHTML = routes(value, closed)
      renderGraph(get('graph'), value.graph, order, saveOrder)
    } catch {
      get('notice').textContent = '网关响应异常'
    }
  }

  async function refresh(action: 'save' | 'clear' | 'read' = 'read') {
    if (signal.aborted || busy) return
    if (action === 'read' && Date.now() < (gateway?.pause?.resumeAt ?? 0)) return
    busy = true
    const controls = ['refresh', 'save', 'clear', 'address', 'secret'].map(input)
    controls.forEach(control => { control.disabled = true })
    get('refresh').textContent = '读取中…'
    try {
      if (action !== 'read') {
        const key = input('secret').value.trim()
        input('secret').value = ''
        const result = await plugin.request('gateway.configure', action === 'save'
          ? { address: input('address').value.trim(), key } : { clear: true }, { signal, timeoutMs: 20_000 })
        if (signal.aborted) return
        get('message').textContent = gatewayWarnings.get(result) ?? ''
        if (result !== 'saved') return
        settings.open = false
        gateway = null
        get('notice').textContent = '正在读取网关…'
        for (const id of ['updated', 'graph', 'routes']) get(id).replaceChildren()
      }
      const reply = await plugin.request('gateway.read', undefined, { signal, timeoutMs: 20_000 })
      if (!signal.aborted) display(reply)
    } catch {
      if (!signal.aborted) get('notice').textContent = '插件暂不可用，请稍后重试。'
    } finally {
      busy = false
      if (!signal.aborted) {
        controls.forEach(control => { control.disabled = false })
        get('refresh').textContent = '刷新'
      }
    }
  }

  get('refresh').onclick = () => refresh()
  get('save').onclick = () => refresh('save')
  get('clear').onclick = () => refresh('clear')
  get('auto').onchange = () => storage.set('autoRefresh', input('auto').checked).catch(() => {
    get('notice').textContent = '无法保存刷新设置。'
  })
  void Promise.all([storage.get('autoRefresh'), storage.get(orderKey)]).then(([auto, saved]) => {
    input('auto').checked = auto !== false
    order = saved
  }).catch(() => {}).then(() => refresh())
  const timer = setInterval(() => {
    if (!doc.hidden && input('auto').checked && gateway?.pause?.reason !== 'not_configured') void refresh()
  }, 60_000)
  return () => {
    controller.abort()
    clearInterval(timer)
    input('secret').value = ''
  }
}

if (typeof document !== 'undefined') {
  const dispose = mountPanel(document, window.orca)
  window.addEventListener('pagehide', dispose, { once: true })
}
