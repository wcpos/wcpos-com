import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Loads each real config against the real SDK build for its runtime and reads what goes on the wire.
type SDK = typeof import('@sentry/nextjs')
type SentRequest = { method?: string; headers?: Record<string, string> }
type SentEvent = {
  exception?: { values: { value: string }[] }
  request?: SentRequest
  breadcrumbs?: { message?: string; category?: string }[]
}

const nodeRequire = createRequire(import.meta.url)
const packageJson = nodeRequire.resolve('@sentry/nextjs/package.json')
const load = (file: string) => nodeRequire(path.resolve(path.dirname(packageJson), file)) as SDK
const build = (condition: 'edge' | 'browser') =>
  load(JSON.parse(readFileSync(packageJson, 'utf8')).exports['.'][condition].require)

// Events carry source lines of this file, so planted values are spelled so that source never matches them.
const plant = (...parts: string[]) => parts.join('')
const CART = plant('planted', 'cartsecret'), NOTE = plant('planted', 'notesecret')
const PASSWORD = plant('planted', 'passwordsecret')
const EMAIL = plant('jane', '@example.com')
const CLIENT_IP = plant('203.0', '.113.9')
const CONSOLE_MARKER = plant('planted', 'consoleline')
const LOOPBACK = plant('127.0', '.0.1')
// Each value was seen on the wire from at least one runtime with our options and scrubber removed. Names the SDK masks itself (token, authorization) are left out: they would pass whatever our config says.
const PLANTED = [CART, NOTE, PASSWORD, EMAIL, encodeURIComponent(EMAIL), CLIENT_IP, CONSOLE_MARKER]

const COOKIE_HEADER = `cart=${CART}`
const TARGET = `/api/auth/login?email=${encodeURIComponent(EMAIL)}`
const HEADERS = {
  Host: 'wcpos.com',
  Cookie: COOKIE_HEADER,
  'X-Forwarded-For': CLIENT_IP,
  'X-Note': NOTE,
  'User-Agent': 'UA/1',
}
const BODY = JSON.stringify({ email: EMAIL, password: PASSWORD })

let sent: string[], sdk: SDK | undefined

/** Runs the real config; only `init` is wrapped, to put a recording request behind the SDK's own transport. */
async function start(real: SDK, config: () => Promise<unknown>) {
  sdk = real
  const transport = (options: Parameters<SDK['createTransport']>[0]) =>
    real.createTransport(options, async ({ body }) => {
      sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body))
      return { statusCode: 200 }
    })
  const init = (options: Parameters<SDK['init']>[0]) => real.init({ ...options, transport })
  vi.doMock('@sentry/nextjs', () => ({ ...real, init }))
  await config()
}

function raised(message: string) {
  try { throw new Error(message) } catch (error) { return error }
}

function captureInRequest(real: SDK, headers: Record<string, string | string[] | undefined>) {
  const context = { routerKind: 'App Router', routePath: '/api/auth/login', routeType: 'route' }
  real.captureRequestError(raised('login route failed'), { path: TARGET, method: 'POST', headers }, context)
  real.captureException(raised('login handler failed'))
}

async function sentEvents(messages: string[]) {
  await sdk?.flush(2000)
  const wire = sent.join('\n')
  const items = wire.split('\n').filter(Boolean).map((line) => JSON.parse(line) as SentEvent)
  const events = items.filter((item) => item.exception)
  expect(events.map((event) => event.exception?.values[0].value).sort()).toEqual(messages) // sent in any order
  expect(PLANTED.filter((value) => wire.includes(value))).toEqual([])
  expect(wire).not.toContain('"ip_address"')
  expect(wire).not.toMatch(/"infer_ip":(?!"never")/)
  return events
}

const isLoginPost = ({ request }: SentEvent) =>
  request?.method === 'POST' && /"user-agent":"UA\/1"/i.test(JSON.stringify(request.headers))

beforeEach(() => {
  sent = []
  vi.resetModules()
  vi.stubEnv('SENTRY_DSN', 'https://public@o0.ingest.sentry.io/0')
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://public@o0.ingest.sentry.io/0')
  vi.stubEnv('NEXT_OTEL_FETCH_DISABLED', '') // the server SDK sets it; stubbed so that it is restored
})

afterEach(async () => {
  await sdk?.close(2000)
  Reflect.deleteProperty(globalThis, '__SENTRY__')
  vi.doUnmock('@sentry/nextjs')
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('server sends no cookie, header, query, body or IP', async () => {
  const real = load(nodeRequire.resolve('@sentry/nextjs'))
  await start(real, () => import('../sentry.server.config'))
  const server = http.createServer(async (req, res) => {
    await new Promise((read) => req.on('data', () => {}).on('end', read)) // the SDK records only `data` listeners
    captureInRequest(real, req.headers)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve))
  try {
    const { port } = server.address() as AddressInfo
    await new Promise((resolve, reject) => {
      const options = { host: LOOPBACK, port, path: TARGET, method: 'POST', headers: HEADERS, agent: false }
      http.request(options, (res) => res.resume().on('end', resolve)).on('error', reject).end(BODY)
    })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
  expect((await sentEvents(['login handler failed', 'login route failed'])).some(isLoginPost)).toBe(true)
})

it('edge sends no cookie, header, query or IP', async () => {
  vi.stubGlobal('AsyncLocalStorage', AsyncLocalStorage) // a global in the edge runtime
  const real = build('edge')
  await start(real, () => import('../sentry.edge.config'))
  const middleware = real.wrapMiddlewareWithSentry(async (request: Request) =>
    captureInRequest(real, Object.fromEntries(request.headers)))
  await middleware(new Request(`https://wcpos.com${TARGET}`, { method: 'POST', headers: HEADERS, body: BODY }))
  expect((await sentEvents(['login handler failed', 'login route failed'])).some(isLoginPost)).toBe(true)
})

it('client sends no query or IP', async () => {
  window.history.replaceState(null, '', TARGET)
  try {
    await start(build('browser'), () => import('../sentry.client.config'))
    sdk?.captureException(raised('login page failed'))
    await sentEvents(['login page failed'])
  } finally {
    window.history.replaceState(null, '', '/')
  }
})

it.each(['server', 'edge', 'client'])('%s error after a console line with an IP carries neither', async (runtime) => {
  if (runtime === 'server') {
    await start(load(nodeRequire.resolve('@sentry/nextjs')), () => import('../sentry.server.config'))
  } else if (runtime === 'edge') {
    vi.stubGlobal('AsyncLocalStorage', AsyncLocalStorage)
    await start(build('edge'), () => import('../sentry.edge.config'))
  } else {
    await start(build('browser'), () => import('../sentry.client.config'))
  }

  console.info(`${CONSOLE_MARKER} ip=${CLIENT_IP}`)
  sdk?.addBreadcrumb({ message: 'kept' })
  sdk?.captureException(raised('later error'))
  const [event] = await sentEvents(['later error'])
  expect(event.breadcrumbs).toContainEqual(expect.objectContaining({ message: 'kept' }))
  expect(event.breadcrumbs).not.toContainEqual(expect.objectContaining({ category: 'console' }))
})
