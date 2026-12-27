import * as Sentry from '@sentry/nextjs'
import { stripRequest } from '@/lib/sentry-scrub/request'
import { scrubBreadcrumb, scrubEvent } from '@/lib/sentry-scrub/scrub'

const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN
const PII_KEYS = ['forwarded', '-ip', 'remote-', 'via', '-user']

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

    // Filter out sensitive data
    beforeSend(event) {
      // Remove sensitive environment variables
      if (event.contexts?.runtime?.env) {
        const env = event.contexts.runtime.env as Record<string, unknown>
        delete env.GITHUB_PRIVATE_KEY
        delete env.KEYGEN_API_TOKEN
        delete env.MEDUSA_PUBLISHABLE_KEY
        delete env.LOKI_API_KEY
      }
      return scrubEvent(stripRequest(event))
    },

    beforeBreadcrumb(breadcrumb) {
      return scrubBreadcrumb(breadcrumb)
    },
  })
}
