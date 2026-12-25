import type { APIRequestContext, Page } from '@playwright/test'
import type {
  StripeConstructor,
  StripeElementsOptionsClientSecret,
} from '@stripe/stripe-js'
import { readFileSync } from 'node:fs'
import path from 'node:path'

declare global {
  interface Window {
    __e2eStripeClientSecret?: string
  }
}

export function readStripeTestKey(): string {
  const source = readFileSync(
    path.join(__dirname, '..', '..', 'src/lib/store-environment.ts'),
    'utf8'
  )
  const key = source.match(/pk_test_[A-Za-z0-9]{20,}/)?.[0]
  if (!key) {
    throw new Error('No Stripe test publishable key in src/lib/store-environment.ts')
  }
  return key
}

export async function enableProvider(
  page: Page,
  provider: 'stripe' | 'paypal'
): Promise<() => number> {
  // The checkout document embeds React Flight data in a quoted script string.
  const field = provider === 'stripe' ? 'stripePublishableKey' : 'paypal'
  const value =
    provider === 'stripe'
      ? readStripeTestKey()
      : { clientId: 'e2e-render-only', environment: 'sandbox' }
  const prefix = `\\"${field}\\":`
  const escaped = JSON.stringify(value).replaceAll('"', '\\"')
  let replacements = 0

  await page.route((url) => url.pathname === '/pro/checkout', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback()

    const response = await route.fetch()
    const html = await response.text()
    const body = html.replaceAll(`${prefix}null`, () => {
      replacements += 1
      return prefix + escaped
    })
    await route.fulfill({ response, body })
  })
  return () => replacements
}

// Runs in the browser. The mock secret has no PaymentIntent behind it, so
// render the real form with Stripe's deferred payment options.
function installDeferredStripeElements() {
  const RealStripe = window.Stripe!
  const wrapper: StripeConstructor = (...args) => {
    const stripe = RealStripe(...args)
    return new Proxy(stripe, {
      get(target, property) {
        if (property === 'elements') {
          return (options: StripeElementsOptionsClientSecret) => {
            const { clientSecret, ...rest } = options
            delete rest.customerSessionClientSecret
            window.__e2eStripeClientSecret = clientSecret
            return target.elements({
              ...rest,
              mode: 'payment',
              amount: 12900,
              currency: 'usd',
            })
          }
        }
        const value = target[property as keyof typeof target]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
  Object.assign(wrapper, RealStripe)
  Object.defineProperty(window, 'Stripe', {
    configurable: true,
    writable: true,
    value: wrapper,
  })
}

export async function useDeferredStripeElements(page: Page): Promise<void> {
  await page.route(/^https:\/\/js\.stripe\.com\/[^/]+\/stripe\.js/, async (route) => {
    const response = await route.fetch()
    const script = await response.text()
    const body = `${script}\n;(${installDeferredStripeElements.toString()})()`
    await route.fulfill({ response, body })
  })
}

export async function providerScriptReachable(
  request: APIRequestContext,
  url: string
): Promise<boolean> {
  try {
    const response = await request.get(url, { timeout: 10_000 })
    return response.ok()
  } catch {
    return false
  }
}
