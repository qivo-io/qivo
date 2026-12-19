import type { BillingPlan } from '../lib/billingTypes'
import { uuid } from './helpers.setup'

export function polarCatalog(plan: BillingPlan) {
  const productId = plan.polar_product_id
  const polarOrg = uuid()
  const metered = (meterId: string | undefined, cents: number) => ({
    id: uuid(),
    product_id: productId,
    amount_type: 'metered_unit',
    price_currency: 'usd',
    is_archived: false,
    tax_behavior: 'exclusive',
    unit_amount: String(cents),
    meter_id: meterId,
    meter: {},
  })
  const meter = (id: string | undefined, eventName: string) => ({
    id,
    filter: {
      conjunction: 'and',
      clauses: [{ property: 'name', operator: 'eq', value: eventName }],
    },
    aggregation: { func: 'sum', property: 'units' },
  })
  const product = {
    id: productId,
    organization_id: polarOrg,
    name: `Qivo ${plan.name}`,
    is_archived: plan.archived,
    is_recurring: true,
    recurring_interval: 'month',
    recurring_interval_count: 1,
    prices: [
      {
        id: uuid(),
        product_id: productId,
        amount_type: 'seat_based',
        price_currency: 'usd',
        is_archived: false,
        tax_behavior: 'exclusive',
        seat_tiers: {
          minimum_seats: 5,
          maximum_seats: null,
          tiers: [{ min_seats: 5, max_seats: null, price_per_seat: plan.seat_price_cents }],
        },
      },
      metered(plan.api_meter_id, plan.api_block_price_cents),
      metered(plan.storage_meter_id, plan.storage_block_price_cents),
    ],
  }
  const organization = {
    id: polarOrg,
    subscription_settings: {
      allow_multiple_subscriptions: false,
      allow_customer_updates: false,
      proration_behavior: 'next_period',
    },
    customer_portal_settings: {
      subscription: { update_seats: false, update_plan: false },
    },
  }
  return new Map<string, unknown>([
    [`/products/${productId}`, product],
    [`/organizations/${polarOrg}`, organization],
    [`/meters/${plan.api_meter_id}`, meter(plan.api_meter_id, 'qivo_api_overage')],
    [`/meters/${plan.storage_meter_id}`, meter(plan.storage_meter_id, 'qivo_storage_overage')],
  ])
}
