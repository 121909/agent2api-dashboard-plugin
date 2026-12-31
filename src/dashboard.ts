import type { GatewaySnapshot } from './protocol'
import { buildGraph, focusModels, maskAccount, providerLabels } from './routes.js'

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

export function timestamp(value: unknown): number | null {
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)) value = Number(value)
  const ms = typeof value === 'number'
    ? (value < 1e12 ? value * 1000 : value)
    : (typeof value === 'string' ? Date.parse(value) : NaN)
  return ms > 0 && ms <= 8.64e15 ? Math.round(ms) : null
}

const gatewayStates = new Map([
  ['candidate', '候选'], ['limited', '限流中'], ['unavailable', '不可用'],
  ['unmapped', '未配置路由'], ['unknown', '状态不明']
])
const periods = ['daily', 'weekly', 'monthly', 'total']
const routeFields = [
  ['模型', 'modelListMode', 'allowedModels'], ['Provider', 'providerListMode', 'allowedProviders'],
  ['账号', 'accountListMode', 'allowedAccounts'], ['路由组', 'routingGroupListMode', 'allowedRoutingGroups']
]

function gatewayText(value: unknown): string | null {
  if (typeof value !== 'string' || /sk-|bearer\s|(?:token|password|api[_-]?key)\s*[:=]/i.test(value)) return null
  return value.trim().slice(0, 240) || null
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(object).filter(item => item !== undefined) : []
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap(item => gatewayText(item) ?? []) : []
}

function parts(...values: unknown[]): string {
  return values.map(value => typeof value === 'number' && Number.isFinite(value) ? value : gatewayText(value))
    .filter(value => value !== null).join(' · ') || '—'
}

function gatewayAccount(account: Record<string, unknown>, name: string, providerName: (id: string) => string): GatewaySnapshot['accounts'][number] {
  const balance = object(account.lowBalance)
  const rules = rows(account.limiters).map(rule => parts(
    rule.type, rule.action, rule.threshold, rule.reset, rule.enabled === false ? '停用' : null
  ))
  for (const group of rows(account.limiterGroups)) {
    const conditions = rows(group.conditions).map(rule => parts(
      rule.join, rule.metric, rule.comparison, rule.threshold, rule.window, names(rule.models).join('/')
    ))
    rules.push(parts(group.target, group.action, group.enabled === false ? '停用' : null, conditions.join('；')))
  }
  const provider = gatewayText(account.provider)
  return {
    name, provider: provider ? providerName(provider) : '—',
    priority: typeof account.priority === 'number' && Number.isFinite(account.priority) ? account.priority : null,
    enabled: bool(account.enabled), available: bool(account.available), allowRouteSkip: bool(account.allowRouteSkip),
    expiresAt: timestamp(account.expiresAt), maxRpm: count(account.maxRpm),
    maxConcurrent: count(account.maxConcurrent), rpmWaitSeconds: count(account.rpmWaitSeconds),
    lowBalance: balance ? parts(balance.active === true ? '是' : balance.active === false ? '否' : null, balance.mode, balance.threshold)
      : account.lowBalance === true ? '是' : account.lowBalance === false ? '否' : '—',
    rules,
    events: rows(account.rateLimits).map(event => ({
      detail: parts(event.model, event.status, event.kind, event.code, event.scope,
        event.state === 'active' ? '限流中' : event.state === 'historical' ? '历史' : '结束时间未知'),
      at: timestamp(event.at), resetAt: timestamp(event.resetAt), guessed: event.guessed === true
    }))
  }
}

function usageLimit(value: unknown): string {
  if (count(value) !== null) return String(value)
  const limits = object(value)
  if (!limits) return '—'
  const result: string[] = []
  for (const period of ['', ...periods, 'limits']) {
    const group = period ? object(limits[period]) : limits
    for (const [field, amount] of Object.entries(group ?? {})) {
      if (/^(?:requests|tokens|(?:max|daily|weekly|monthly|total)(?:Requests|Tokens))$/.test(field) && count(amount) !== null) {
        result.push(`${period ? period + '.' : ''}${field} ${amount}`)
      }
    }
  }
  return result.join('、') || '—'
}

type Row = Record<string, unknown>

function seconds(value: unknown) {
  const ms = timestamp(value)
  return ms === null ? null : ms / 1000
}

function normalizeAccount(row: Row, now: number) {
  const rateLimits = Object.entries(object(row.rateLimits) ?? {}).flatMap(([model, value]) => {
    const event = object(value)
    if (!event) return []
    const resetAt = seconds(event.resetAt)
    return [{ model, at: seconds(event.at), resetAt, scope: gatewayText(event.scope), kind: gatewayText(event.kind),
      status: count(event.status), code: count(event.code), guessed: bool(event.guessed),
      state: !resetAt ? 'unknown' : resetAt > now ? 'active' : 'historical' }]
  }).sort((first, second) => (second.at ?? 0) - (first.at ?? 0))
  return {
    id: gatewayText(row.id), provider: gatewayText(row.provider),
    name: maskAccount(gatewayText(row.displayName) ?? gatewayText(row.name)),
    routingGroups: Array.isArray(row.routingGroups) ? names(row.routingGroups) : null,
    enabled: bool(row.enabled), available: bool(row.available), allowRouteSkip: bool(row.allowRouteSkip),
    expiresAt: seconds(row.expiresAt), priority: row.priority, maxRpm: row.maxRpm,
    maxConcurrent: row.maxConcurrent, rpmWaitSeconds: row.rpmWaitSeconds,
    lowBalance: row.lowBalance, limiters: row.limiters, limiterGroups: row.limiterGroups, rateLimits
  }
}

function modelCandidates(accounts: ReturnType<typeof normalizeAccount>[], mapping: Map<string, string[]>, now: number) {
  return focusModels.map(model => {
    const providers = [...mapping].filter(([, models]) => models.includes(model)).map(([id]) => id)
    const candidates = accounts.flatMap(account => {
      const { id, provider, name, enabled, available, expiresAt } = account
      if (!provider || !providers.includes(provider)) return []
      const limits = account.rateLimits.filter(event => event.scope === 'account' || event.model === model)
      const state = enabled === false || available === false || (expiresAt !== null && expiresAt <= now) ? 'unavailable'
        : limits.some(event => event.state === 'active') ? 'limited'
        : enabled == null || available == null || limits.some(event => event.state === 'unknown') ? 'unknown' : 'candidate'
      return [{ id, provider, name, state }]
    })
    const states = new Set(candidates.map(account => account.state))
    const state = !providers.length ? 'unmapped' : states.has('candidate') ? 'candidate'
      : states.has('unknown') || providers.some(id => !candidates.some(account => account.provider === id)) ? 'unknown'
      : states.has('limited') ? 'limited' : 'unavailable'
    return { model, providers, accounts: candidates, state }
  })
}

function labelsFrom(data: Row, field: 'label' | 'name') {
  const labels = new Map<string, string>()
  for (const provider of rows(data.providers)) {
    const id = gatewayText(provider.id), label = gatewayText(provider[field])
    if (id && label && !labels.has(id)) labels.set(id, label)
  }
  return labels
}

export function needsCustomProviders(accountData: Row, keyData: Row) {
  const labels = labelsFrom(keyData, 'label')
  const ids = [...Object.keys(object(keyData.modelsByProvider) ?? {}),
    ...rows(accountData.accounts).map(account => account.provider),
    ...rows(keyData.keys).flatMap(key => names(key.allowedProviders))]
  return ids.some(id => typeof id === 'string' && !labels.has(id))
}

export function parseSnapshot(accountData: Row, keyData: Row, customData: Row, secret: string, nowMs: number): GatewaySnapshot {
  const now = nowMs / 1000
  const accountRows = rows(accountData.accounts), keyRows = rows(keyData.keys)
  const accounts = accountRows.map(row => normalizeAccount(row, now))
  const keys = keyRows.flatMap((row, index) => {
    const expires = seconds(row.expiresAt)
    if (row.enabled !== true || row.expired === true || (expires && expires <= now) || object(row.usage)?.exceeded === true) return []
    const scopes = Object.fromEntries(routeFields.flatMap(([, mode, field]) => [[mode, gatewayText(row[mode])], [field, names(row[field])]]))
    return [{ ...scopes, label: `Key #${index + 1}`, inFlight: count(row.inFlight), maxConcurrent: count(row.maxConcurrent),
      usage: row.usage, usageLimit: row.usageLimit }]
  })
  const mapping = new Map<string, string[]>()
  for (const [provider, models] of Object.entries(object(keyData.modelsByProvider) ?? {})) {
    const id = gatewayText(provider)
    if (id) mapping.set(id, [...new Set(names(models))])
  }
  const providerNames = Object.fromEntries([...labelsFrom(customData, 'name'), ...labelsFrom(keyData, 'label')])
  const snapshot = gatewaySnapshot({ accounts, keys, providerNames, accountNamesMasked: true,
    modelsByProvider: Object.fromEntries(mapping), gptModels: modelCandidates(accounts, mapping, now),
    usableKeyCount: count(keyData.usableKeyCount) ?? keys.length, fetched_at: now, cached: false })
  const replacements = new Map<string, string>()
  for (const account of accountRows) {
    for (const name of [account.name, account.displayName]) {
      if (typeof name === 'string' && Array.from(name.trim()).length >= 5) replacements.set(name.trim(), maskAccount(name.trim()))
    }
  }
  for (const key of [secret, ...keyRows.map(row => row.key)]) {
    if (typeof key === 'string' && key) replacements.set(key, '[已脱敏]')
  }
  const sensitive = [...replacements].sort(([first], [second]) => second.length - first.length)
  return JSON.parse(JSON.stringify(snapshot, (_, value) => {
    if (typeof value !== 'string') return value
    for (const [needle, replacement] of sensitive) value = value.replaceAll(needle, () => replacement)
    return value
  }))
}

function gatewaySnapshot(data: Record<string, unknown>): GatewaySnapshot {
  const accountNames = new Map<string, string>()
  const labels = providerLabels(data)
  const providerName = (id: string) => labels.get(id) ?? id
  const accounts = rows(data.accounts).map(account => {
    const id = gatewayText(account.id)
    const name = maskAccount(gatewayText(account.name), data.accountNamesMasked === true)
    if (id && name) accountNames.set(id, name)
    return gatewayAccount(account, name, providerName)
  })
  return {
    accountNamesMasked: true, fetchedAt: timestamp(data.fetched_at), cached: bool(data.cached), usableKeyCount: count(data.usableKeyCount),
    accounts, graph: buildGraph(data, gatewayText),
    models: rows(data.gptModels).map(model => ({
      model: gatewayText(model.model) ?? '—', state: gatewayStates.get(gatewayText(model.state) ?? '') ?? '—',
      candidates: rows(model.accounts).map(account => {
        const provider = gatewayText(account.provider)
        const name = account.name ? maskAccount(gatewayText(account.name), data.accountNamesMasked === true) : provider ? providerName(provider) : '—'
        return `${name}（${gatewayStates.get(gatewayText(account.state) ?? '') ?? '—'}）`
      }).join('、') || names(model.providers).map(providerName).join('、') || '—'
    })),
    providers: Object.entries(object(data.modelsByProvider) ?? {}).map(([provider, models]) => {
      const id = gatewayText(provider)
      return `${id ? providerName(id) : '—'}：${names(models).join('、') || '—'}`
    }),
    keys: rows(data.keys).map((key, index) => {
      const usage = object(key.usage)
      return {
        label: typeof key.label === 'string' && /^Key #\d+$/.test(key.label) ? key.label : `Key #${index + 1}`,
        routes: routeFields.map(([label, mode, field]) => {
          const allowed = names(key[field]).map(item => field === 'allowedAccounts' ? accountNames.get(item) ?? maskAccount(item)
            : field === 'allowedProviders' ? providerName(item) : item)
          return `${label} (${gatewayText(key[mode]) ?? '—'})：${allowed.join('、') || '—'}`
        }),
        inFlight: count(key.inFlight), maxConcurrent: count(key.maxConcurrent),
        usage: periods.flatMap(period => {
          const window = object(usage?.[period])
          return window ? [`${period}：${count(window.requests) ?? '—'} 请求 / ${count(window.tokens) ?? '—'} tokens`] : []
        }),
        limit: usageLimit(key.usageLimit)
      }
    })
  }
}
