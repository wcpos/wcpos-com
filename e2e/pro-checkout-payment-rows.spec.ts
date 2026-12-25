import { test, expect } from '@playwright/test'
import {
  completeBillingStep,
  openYearlyCheckout,
  signInAs,
} from './helpers/checkout'
import {
  enableProvider,
  providerScriptReachable,
  useDeferredStripeElements,
} from './helpers/payment-providers'

/**
 * Real provider scripts in test mode, render only. Enable one provider per
 * test because Stripe's wallet row mounts late and moves the rows below it.
 * These tests do not cover a real PaymentIntent, order creation or payment.
 */
test.describe('Checkout payment rows (real provider scripts, render only)', () => {
  test.setTimeout(90_000)

  test.beforeEach(async ({ context, baseURL }) => {
    await signInAs(context, baseURL, 'e2e-none')
  })

  test('renders the Stripe card form', async ({ page, request }) => {
    // Probe a fixed URL so a package bump that loads a wrong URL fails the test.
    test.skip(
      !(await providerScriptReachable(request, 'https://js.stripe.com/v3/')),
      'js.stripe.com is unreachable'
    )

    const replacements = await enableProvider(page, 'stripe')
    await useDeferredStripeElements(page)
    await openYearlyCheckout(page)
    expect(replacements()).toBeGreaterThan(0)
    await completeBillingStep(page)

    await expect(page.getByTestId('payment-method-stripe')).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await expect(page.getByTestId('payment-method-paypal')).toHaveCount(0)

    const frame = page
      .frameLocator('iframe[title="Secure payment input frame"]')
      .first()
    await expect(frame.locator('[name="number"]')).toBeVisible({ timeout: 30_000 })
    await expect(frame.locator('[name="expiry"]')).toBeVisible({ timeout: 30_000 })
    await expect(frame.locator('[name="cvc"]')).toBeVisible({ timeout: 30_000 })

    const payButton = page.getByRole('button', { name: /^Pay \$129\.00/ })
    await expect(payButton).toBeVisible()
    await expect(payButton).toBeEnabled()
    const secret = await page.evaluate(() => window.__e2eStripeClientSecret)
    expect(secret).toMatch(/^pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+$/)
  })

  test('renders the PayPal button', async ({ page, request }) => {
    test.skip(
      !(await providerScriptReachable(
        request,
        'https://www.sandbox.paypal.com/web-sdk/v6/core'
      )),
      'www.sandbox.paypal.com is unreachable'
    )

    const replacements = await enableProvider(page, 'paypal')
    await openYearlyCheckout(page)
    expect(replacements()).toBeGreaterThan(0)
    await completeBillingStep(page)

    await expect(page.getByTestId('payment-method-paypal')).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await expect(page.getByTestId('payment-method-stripe')).toHaveCount(0)

    const button = page.locator('paypal-button')
    await expect(button).toBeVisible({ timeout: 30_000 })
    await expect.poll(() =>
      button.evaluate((element) => {
        const { width, height } = element.getBoundingClientRect()
        return !!element.shadowRoot && width >= 100 && height >= 30
      })
    ).toBe(true)
  })
})
