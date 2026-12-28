import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mockGetCustomer = vi.fn()
const mockGetResolvedCustomerLicenses = vi.fn()
const mockVerifyDownloadToken = vi.fn()
const mockGetProPluginReleases = vi.fn()
const mockGetProPluginPrereleases = vi.fn()
const mockFetchReleaseAsset = vi.fn()
const mockDownloadInfo = vi.fn()
const mockDownloadWarn = vi.fn()
const mockDownloadError = vi.fn()
const mockDownloadFatal = vi.fn()
const mockTrackServerEvent = vi.fn()

vi.mock('@/lib/medusa-auth', () => ({
  getCustomer: (...args: unknown[]) => mockGetCustomer(...args),
}))

vi.mock('@/lib/customer-licenses', () => ({
  getResolvedCustomerLicenses: (...args: unknown[]) =>
    mockGetResolvedCustomerLicenses(...args),
}))

vi.mock('@/lib/download-token', () => ({
  verifyDownloadToken: (...args: unknown[]) => mockVerifyDownloadToken(...args),
}))

vi.mock('@/services/core/business/pro-downloads', () => ({
  getProPluginPrereleases: () => mockGetProPluginPrereleases(),
  getProPluginReleases: (...args: unknown[]) =>
    mockGetProPluginReleases(...args),
}))

vi.mock('@/services/core/external/github-asset', () => ({
  fetchReleaseAsset: (...args: unknown[]) => mockFetchReleaseAsset(...args),
}))

vi.mock('@/lib/logger', () => ({
  downloadLogger: {
    info: (...args: unknown[]) => mockDownloadInfo(...args),
    warn: (...args: unknown[]) => mockDownloadWarn(...args),
    error: (...args: unknown[]) => mockDownloadError(...args),
    fatal: (...args: unknown[]) => mockDownloadFatal(...args),
  },
}))

vi.mock('@/services/core/analytics/posthog-service', () => ({
  trackServerEvent: (...args: unknown[]) => mockTrackServerEvent(...args),
}))

const mockEnv = vi.hoisted(() => ({
  DOWNLOAD_TOKEN_SECRET: undefined as string | undefined,
  KEYGEN_API_TOKEN: 'keygen-token-secret' as string | undefined,
}))

vi.mock('@/utils/env', () => ({
  env: mockEnv,
}))

import { GET } from './route'

function makeRelease(version: string, publishedAt: string) {
  return {
    version,
    tagName: `v${version}`,
    name: `WCPOS Pro ${version}`,
    releaseNotes: '',
    publishedAt,
    assetName: `woocommerce-pos-pro-${version}.zip`,
    assetApiUrl: `https://api.github.com/assets/${version}`,
    assetUrl: `https://downloads.example.com/${version}.zip`,
  }
}

function servedAsset() {
  return {
    stream: new Response('zip-binary').body,
    filename: 'woocommerce-pos-pro-1.9.0.zip',
    contentType: 'application/zip' as const,
  }
}

const ACTIVE_LICENCE = { status: 'active', expiry: null }

const DISTINCT_ID = '01890f3e-8b3a-4cc2-98c4-dc0c0c0c0c0c'
const ADDRESS = '203.0.113.9'

function downloadRequest({
  token = 'test',
  cookie = `wcpos-analytics-consent=granted; wcpos-distinct-id=${DISTINCT_ID}; NEXT_LOCALE=fr`,
  userAgent,
}: {
  token?: string | null
  cookie?: string
  userAgent?: string
} = {}) {
  const url = new URL('http://localhost/api/account/download')
  if (token !== null) url.searchParams.set('token', token)

  return new NextRequest(url, {
    headers: {
      'x-forwarded-for': ADDRESS,
      ...(cookie ? { cookie } : {}),
      ...(userAgent ? { 'user-agent': userAgent } : {}),
    },
  })
}

describe('GET /api/account/download', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockGetProPluginPrereleases.mockResolvedValue([])
    mockEnv.DOWNLOAD_TOKEN_SECRET = 'download-token-secret'
    mockEnv.KEYGEN_API_TOKEN = 'keygen-token-secret'
    mockTrackServerEvent.mockResolvedValue(undefined)
  })

  afterEach(() => {
    expect([...mockDownloadWarn.mock.calls, ...mockDownloadError.mock.calls].flat()).not.toContain(ADDRESS)
  })

  it.each(['active', 'expired', 'unknown'])('authorizes beta downloads for %s licences', async (status) => {
    const beta = { ...makeRelease('2.0.0-beta.1', '2024-01-01'), prerelease: true }
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockGetProPluginReleases.mockResolvedValueOnce([])
    mockGetProPluginPrereleases.mockResolvedValueOnce([beta])
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true, licenses: [{ status, expiry: status === 'active' ? null : '2025-01-01' }],
    })
    mockVerifyDownloadToken.mockReturnValueOnce({ customerId: 'cust_1', version: beta.version })
    mockFetchReleaseAsset.mockResolvedValueOnce(servedAsset())
    const response = await GET(downloadRequest())
    expect(response.status).toBe(status === 'active' ? 200 : 403)
    if (status === 'active') {
      expect(mockFetchReleaseAsset).toHaveBeenCalledWith(beta)
      expect(await response.text()).toBe('zip-binary')
    } else expect(mockFetchReleaseAsset).not.toHaveBeenCalled()
  })

  it('returns 401 when unauthenticated', async () => {
    mockGetCustomer.mockResolvedValueOnce(null)

    const response = await GET(downloadRequest())

    expect(response.status).toBe(401)
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('returns 500 and pages (fatal) when no signing secret is configured', async () => {
    mockEnv.DOWNLOAD_TOKEN_SECRET = undefined
    mockEnv.KEYGEN_API_TOKEN = undefined
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })

    const response = await GET(downloadRequest())
    const json = await response.json()

    expect(response.status).toBe(500)
    expect(json.errorCode).toBe('download_token_secret_missing')
    expect(mockVerifyDownloadToken).not.toHaveBeenCalled()
    // Infra broken — fatal so Discord + email page on it.
    expect(mockDownloadFatal).toHaveBeenCalled()
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('returns 500 when DOWNLOAD_TOKEN_SECRET is missing even if KEYGEN_API_TOKEN is configured', async () => {
    mockEnv.DOWNLOAD_TOKEN_SECRET = undefined
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })

    const response = await GET(downloadRequest())
    const json = await response.json()

    expect(response.status).toBe(500)
    expect(json.errorCode).toBe('download_token_secret_missing')
    expect(mockVerifyDownloadToken).not.toHaveBeenCalled()
    expect(mockDownloadFatal).toHaveBeenCalled()
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('returns 400 without capturing when the download token is missing', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })

    const response = await GET(downloadRequest({ token: null }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ errorCode: 'missing_token' })
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('returns 403 and audits a token whose customerId does not match', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'someone_else',
      version: '1.9.0',
      expiresAt: Date.now() + 60_000,
    })

    const response = await GET(downloadRequest())

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ errorCode: 'invalid_token' })
    expect(mockDownloadWarn.mock.calls[0][0]).toEqual([
      'Download denied: invalid/mismatched token. customer=',
      '',
    ])
    expect(mockDownloadWarn.mock.calls[0].slice(1)).toEqual([
      'cust_1',
    ])
    expect(mockGetProPluginReleases).not.toHaveBeenCalled()
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('returns 404 when the requested version does not exist', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'cust_1',
      version: '9.9.9',
      expiresAt: Date.now() + 60_000,
    })
    mockGetProPluginReleases.mockResolvedValueOnce([
      makeRelease('1.9.0', '2026-01-15T00:00:00Z'),
    ])
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true,
      licenses: [ACTIVE_LICENCE],
    })

    const response = await GET(downloadRequest())

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ errorCode: 'release_not_found' })
    expect(mockDownloadWarn.mock.calls[0][0]).toEqual([
      'Download denied: release not found. version=',
      ' customer=',
      '',
    ])
    expect(mockDownloadWarn.mock.calls[0].slice(1)).toEqual([
      '9.9.9',
      'cust_1',
    ])
    expect(mockFetchReleaseAsset).not.toHaveBeenCalled()
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('returns 403 and audits when the release exists but is not entitled', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'cust_1',
      version: '1.9.0',
      expiresAt: Date.now() + 60_000,
    })
    mockGetProPluginReleases.mockResolvedValueOnce([
      makeRelease('1.9.0', '2026-01-15T00:00:00Z'),
    ])
    // Expired licence with a ceiling before the release date — not entitled.
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true,
      licenses: [{ status: 'expired', expiry: '2025-01-01T00:00:00Z' }],
    })

    const response = await GET(downloadRequest())

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({ errorCode: 'forbidden' })
    expect(mockDownloadWarn.mock.calls[0][0]).toEqual([
      'Download denied: not entitled. version=',
      ' customer=',
      '',
    ])
    expect(mockDownloadWarn.mock.calls[0].slice(1)).toEqual([
      '1.9.0',
      'cust_1',
    ])
    expect(mockFetchReleaseAsset).not.toHaveBeenCalled()
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('streams, audits, then captures the retrieved release with only safe properties', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'cust_1',
      version: '1.9.0',
      expiresAt: Date.now() + 60_000,
    })
    mockGetProPluginReleases.mockResolvedValueOnce([
      makeRelease('1.9.0', '2026-01-15T00:00:00Z'),
    ])
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true,
      licenses: [ACTIVE_LICENCE],
    })
    mockFetchReleaseAsset.mockResolvedValueOnce(servedAsset())

    const response = await GET(downloadRequest({
      cookie: `wcpos-analytics-consent=granted; wcpos-distinct-id=${DISTINCT_ID}; NEXT_LOCALE=fr-fr`,
      userAgent: 'private-browser-agent',
    }))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/zip')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="woocommerce-pos-pro-1.9.0.zip"'
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    await expect(response.text()).resolves.toBe('zip-binary')
    // Successful download is audited (who/what/when).
    expect(mockDownloadInfo.mock.calls[0]?.[0]).toEqual([
      'Download served. customer=',
      ' version=',
      ' asset=',
      ' ip=',
      ' ua=',
      '',
    ])
    expect(mockDownloadInfo.mock.calls[0]?.slice(1)).toEqual([
      'cust_1',
      '1.9.0',
      'woocommerce-pos-pro-1.9.0.zip',
      ADDRESS,
      'private-browser-agent',
    ])
    expect(mockVerifyDownloadToken).toHaveBeenCalledWith(
      'test',
      'download-token-secret'
    )
    expect(mockTrackServerEvent).toHaveBeenCalledOnce()
    expect(mockTrackServerEvent).toHaveBeenCalledWith('pro_downloaded', {
      distinct_id: DISTINCT_ID,
      version: '1.9.0',
      channel: 'account',
      locale: 'fr-FR',
    })
    expect(mockFetchReleaseAsset.mock.invocationCallOrder[0]).toBeLessThan(
      mockTrackServerEvent.mock.invocationCallOrder[0]!
    )

    const properties = mockTrackServerEvent.mock.calls[0]?.[1]
    expect(properties).not.toHaveProperty('ip')
    expect(properties).not.toHaveProperty('user_agent')
    expect(properties).not.toHaveProperty('filename')
    expect(properties).not.toHaveProperty('token')
    expect(properties).not.toHaveProperty('license')
    expect(properties).not.toHaveProperty('customer_id')
    expect(JSON.stringify(properties)).not.toContain('cust_1')
    expect(JSON.stringify(properties)).not.toContain('private-browser-agent')
    expect(JSON.stringify(properties)).not.toContain('woocommerce-pos-pro')
  })

  it('skips capture rather than falling back to the customer ID when the distinct-ID cookie is absent', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'cust_1',
      version: '1.9.0',
      expiresAt: Date.now() + 60_000,
    })
    mockGetProPluginReleases.mockResolvedValueOnce([
      makeRelease('1.9.0', '2026-01-15T00:00:00Z'),
    ])
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true,
      licenses: [ACTIVE_LICENCE],
    })
    mockFetchReleaseAsset.mockResolvedValueOnce(servedAsset())

    const response = await GET(downloadRequest({
      cookie: 'wcpos-analytics-consent=granted; NEXT_LOCALE=fr',
    }))

    expect(response.status).toBe(200)
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it.each([
    'buyer@example.com',
    '01890f3e-8b3a-7cc2-98c4-dc0c0c0c0c0c',
    'x'.repeat(257),
  ])('skips capture for an invalid anonymous distinct ID %s', async (distinctId) => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'cust_1',
      version: '1.9.0',
      expiresAt: Date.now() + 60_000,
    })
    mockGetProPluginReleases.mockResolvedValueOnce([
      makeRelease('1.9.0', '2026-01-15T00:00:00Z'),
    ])
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true,
      licenses: [ACTIVE_LICENCE],
    })
    mockFetchReleaseAsset.mockResolvedValueOnce(servedAsset())

    const response = await GET(downloadRequest({
      cookie: `wcpos-analytics-consent=granted; wcpos-distinct-id=${distinctId}; NEXT_LOCALE=fr`,
    }))

    expect(response.status).toBe(200)
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })

  it('omits an unsupported locale instead of forwarding it', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'cust_1',
      version: '1.9.0',
      expiresAt: Date.now() + 60_000,
    })
    mockGetProPluginReleases.mockResolvedValueOnce([
      makeRelease('1.9.0', '2026-01-15T00:00:00Z'),
    ])
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true,
      licenses: [ACTIVE_LICENCE],
    })
    mockFetchReleaseAsset.mockResolvedValueOnce(servedAsset())

    const response = await GET(downloadRequest({
      cookie: `wcpos-analytics-consent=granted; wcpos-distinct-id=${DISTINCT_ID}; NEXT_LOCALE=not-a-locale`,
    }))

    expect(response.status).toBe(200)
    expect(mockTrackServerEvent).toHaveBeenCalledWith('pro_downloaded', {
      distinct_id: DISTINCT_ID,
      version: '1.9.0',
      channel: 'account',
    })
  })

  it('returns 502 and pages (error) when the asset cannot be fetched', async () => {
    mockGetCustomer.mockResolvedValueOnce({ id: 'cust_1' })
    mockVerifyDownloadToken.mockReturnValueOnce({
      customerId: 'cust_1',
      version: '1.9.0',
      expiresAt: Date.now() + 60_000,
    })
    mockGetProPluginReleases.mockResolvedValueOnce([
      makeRelease('1.9.0', '2026-01-15T00:00:00Z'),
    ])
    mockGetResolvedCustomerLicenses.mockResolvedValueOnce({
      authenticated: true,
      licenses: [ACTIVE_LICENCE],
    })
    mockFetchReleaseAsset.mockResolvedValueOnce(null)

    const response = await GET(downloadRequest())

    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toEqual({ errorCode: 'asset_unavailable' })
    expect(mockDownloadError).toHaveBeenCalledWith(
      ['Failed to fetch release asset after retries. version=', ' customer=', ''],
      '1.9.0',
      'cust_1'
    )
    expect(mockTrackServerEvent).not.toHaveBeenCalled()
  })
})
