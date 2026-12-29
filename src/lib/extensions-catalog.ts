// JSON copied from wcpos/extensions catalog.json at source.commit, with no runtime fetch.
import catalog from './extensions-catalog.json'

export const EXTENSIONS_DOCS_URL = 'https://docs.wcpos.com/manage-store/add-ons'

export interface CatalogExtension {
  slug: string
  name: string
  description: string
  category: string
  requiresPro: boolean
  docsUrl: string
}

const DOCS_PATHS: Record<string, string> = {
  'email-invoice-gateway': '/sell/take-payment/email-invoice',
  'mercadopago-terminal-for-woocommerce': '/hardware/card-readers/mercado-pago',
  'mollie-terminal-for-woocommerce': '/hardware/card-readers/mollie',
  'payarc-terminal-for-woocommerce': '/hardware/card-readers/payarc',
  'paypal-reader-for-woocommerce': '/hardware/card-readers/paypal-zettle',
  'square-terminal-for-woocommerce': '/hardware/card-readers/square-terminal',
  'stripe-terminal-for-woocommerce': '/hardware/card-readers/stripe-terminal',
  'sumup-terminal-for-woocommerce': '/hardware/card-readers/sumup',
  'windcave-terminal-for-woocommerce': '/hardware/card-readers/windcave',
  'wcpos-vipps': '/sell/take-payment/vipps-mobilepay',
  'wcpos-atum': '/manage-store/stores/atum-locations',
  'wcpos-polylang': '/settings/languages/polylang',
  'wcpos-storeapps-smart-coupons': '/manage-store/coupons/smart-coupons',
  'wcpos-wp-multilang': '/settings/languages/wp-multilang',
  'wcpos-wpml': '/settings/languages/wpml',
}

export const EXTENSIONS_CATALOG_SOURCE: {
  repo: string
  path: string
  commit: string
} = catalog.source

export const EXTENSIONS: CatalogExtension[] = catalog.extensions.map((entry) => ({
  slug: entry.slug,
  name: entry.name,
  description: entry.description,
  category: entry.category,
  requiresPro: entry.requires_pro,
  docsUrl: DOCS_PATHS[entry.slug]
    ? 'https://docs.wcpos.com' + DOCS_PATHS[entry.slug]
    : EXTENSIONS_DOCS_URL,
}))
