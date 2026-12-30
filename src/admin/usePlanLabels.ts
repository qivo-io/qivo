import { useCurrentLocale, useText } from '@/i18n/text'
import { BILLING_STATUS_LABELS } from '@/lib/billingDisplay'

export function usePlanLabels(paidNames: string[]) {
  const t = useText('adminOps')
  const free = BILLING_STATUS_LABELS.free
  const names = new Intl.Collator(useCurrentLocale(), { sensitivity: 'accent' })
  const collision = paidNames.some((name) => names.compare(name, free) === 0)
  const paid = (name: string) => (collision ? t('paidPlanName', { name }) : name)
  return { free, paid }
}
