import * as Sentry from '@sentry/nextjs'
import { stripRequest } from '@/lib/sentry-scrub/request'
import { scrubBreadcrumb, scrubEvent } from '@/lib/sentry-scrub/scrub'

const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN
const PII_KEYS = ['forwarded', '-ip', 'remote-', 'via', '-user']

// Errors only: session replay and tracing were removed on 2026-11-23; bringing them back is a privacy/cookie-notice decision for Paul; browser sessions are off too.
if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,

    // Environment
    environment: process.env.NODE_ENV,

    // Setting this option to true will print useful information to the console while you're setting up Sentry.
    debug: false,

    // v11 collects everything and attaches message stacks by default; these keep the v10 behaviour. With stacks on, every log-sink message would share the sink's stack and could merge into one issue.
    attachStacktrace: false,
    dataCollection: {
      userInfo: false,
      cookies: { deny: PII_KEYS },
      httpHeaders: { request: { deny: PII_KEYS }, response: { deny: PII_KEYS } },
      httpBodies: [],
      urlQueryParams: { deny: PII_KEYS },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
    },

    integrations: (defaults) => defaults.filter((integration) => integration.name !== 'BrowserSession'),

    // Filter out sensitive data
    beforeSend(event) {
      // Remove email from user context if present
      if (event.user?.email) {
        event.user.email = '***@***'
      }
      return scrubEvent(stripRequest(event))
    },

    beforeBreadcrumb(breadcrumb) {
      return scrubBreadcrumb(breadcrumb)
    },

    // Ignore common errors that aren't actionable
    ignoreErrors: [
      // Network errors that are user-side
      'NetworkError',
      'Network request failed',
      // Browser extension errors
      'chrome-extension://',
      'moz-extension://',
    ],
  })
}
