import { useCallback, useEffect, useRef, useState } from 'react'
import { LimitedInput } from '@/components/LimitedField'
import { SettingsField, SettingsGroup, SettingsSection } from '@/components/settingsPage'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { useCurrentLocale, useText } from '@/i18n/text'
import { billingError, billingMoney, billingUserPrice } from '@/lib/billingDisplay'
import { useClosingWords } from '@/lib/closingWords'
import { convex } from '@/lib/convex'
import { overLimit } from '@/lib/fieldLimits'
import { restoreFocus } from '@/lib/focusVisibility'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { api } from '../../../convex/_generated/api'
import type { BillingPlan } from '../../../convex/lib/billingTypes'
import { LIMITS, PLAN_CURRENCIES } from '../../../convex/lib/limits'
import { runAction, sendMutation } from '../convex'
import { AdminPageHeader, AdminRefresh } from '../ui'

type Refusal = { cause: unknown }
type PlanMessage = { key: 'planCreated' } | { key: 'defaultChanged' | 'connected'; name: string }

const initial = {
  name: '',
  currency: 'usd',
  seatPrice: '1',
  minimumSeats: '5',
  storagePerSeat: '1',
  minimumStorage: '5',
  callsPerSeat: '25000',
  storageBlockPrice: '1',
  apiBlockPrice: '1',
  apiBlockSize: '25000',
  polarProduct: '',
  apiMeter: '',
  storageMeter: '',
}

export function BillingPlans() {
  const t = useText('adminOps')
  const locale = useCurrentLocale()
  const [plans, setPlans] = useState<BillingPlan[] | null>(null)
  const [defaultId, setDefaultId] = useState<string | null>(null)
  const [form, setForm] = useState(initial)
  const [error, setError] = useState<Refusal | null>(null)
  const [message, setMessage] = useState<PlanMessage | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const latestRead = useRef(0)
  const activeWrite = useRef(false)
  const dirty = Object.keys(initial).some((key) => form[key] !== initial[key])
  useUpdateBlocker(dirty || busy)

  const reload = useCallback(async () => {
    const read = ++latestRead.current
    setLoading(true)
    setError(null)
    try {
      const result = await convex.query(api.adminBilling.listPlans, {})
      if (read !== latestRead.current) return
      setPlans(result.plans)
      setDefaultId(result.default_plan_id)
    } catch (cause) {
      if (read === latestRead.current) setError({ cause })
    } finally {
      if (read === latestRead.current) setLoading(false)
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])

  /** Runs one change, then reloads the catalogue. Answers whether the
   * change landed. Its refusal goes to `refuse`, the page's alert unless a
   * dialog shows it, and a reload that fails after it landed goes to the
   * page's alert. */
  async function write(work: () => Promise<void>, refuse: (refusal: Refusal) => void = setError) {
    if (activeWrite.current) return false
    activeWrite.current = true
    const release = beginUpdateBlock()
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      try {
        await work()
      } catch (cause) {
        refuse({ cause })
        return false
      }
      await reload()
      return true
    } finally {
      activeWrite.current = false
      setBusy(false)
      release()
    }
  }

  function create(event: React.FormEvent) {
    event.preventDefault()
    void write(async () => {
      await runAction(api.billingActions.createPlan, {
        plan: {
          name: form.name.trim(),
          currency: form.currency,
          seat_price_cents: Math.round(Number(form.seatPrice) * 100),
          minimum_seats: Number(form.minimumSeats),
          storage_gb_per_seat: Number(form.storagePerSeat),
          minimum_storage_gb: Number(form.minimumStorage),
          api_calls_per_seat: Number(form.callsPerSeat),
          storage_block_price_cents: Math.round(Number(form.storageBlockPrice) * 100),
          api_block_price_cents: Math.round(Number(form.apiBlockPrice) * 100),
          api_block_size: Number(form.apiBlockSize),
          ...(form.polarProduct.trim() ? { polar_product_id: form.polarProduct.trim() } : {}),
          ...(form.apiMeter.trim() ? { api_meter_id: form.apiMeter.trim() } : {}),
          ...(form.storageMeter.trim() ? { storage_meter_id: form.storageMeter.trim() } : {}),
        },
      })
      setForm(initial)
      setMessage({ key: 'planCreated' })
    })
  }

  const field = (
    key: keyof typeof initial,
    label: string,
    options: { number?: boolean; min?: number; step?: string; hint?: string } = {},
  ) => (
    <SettingsField key={key} label={label} hint={options.hint} width={400}>
      <Input
        aria-label={label}
        type={options.number ? 'number' : 'text'}
        min={options.min}
        step={options.step ?? (options.number ? '1' : undefined)}
        required={!['polarProduct', 'apiMeter', 'storageMeter'].includes(key)}
        value={form[key]}
        disabled={busy}
        onChange={(event) => setForm((value) => ({ ...value, [key]: event.target.value }))}
        className="w-full bg-surface-1"
      />
    </SettingsField>
  )

  return (
    <div data-billing-plans>
      <AdminPageHeader
        title={t('billingPlans')}
        description={t('plansDescription')}
        actions={<AdminRefresh loading={loading} disabled={busy} onClick={reload} />}
      />
      {error && (
        <p role="alert" className="mb-4 text-sm text-danger">
          {billingError(error.cause)}
        </p>
      )}
      {message && (
        <p role="status" className="mb-4 text-sm text-text-2">
          {message.key === 'planCreated' ? t(message.key) : t(message.key, { name: message.name })}
        </p>
      )}
      <SettingsSection
        title={t('planVersions')}
        description={plans ? t('versions', { count: plans.length }) : undefined}
      >
        {plans === null && !error && (
          <p role="status" className="text-sm text-text-2">
            {t('loadingPlans')}
          </p>
        )}
        {plans?.length === 0 && (
          <div className="border border-dashed border-border p-6 text-sm text-text-2">
            <p className="font-semibold text-text-1">{t('noPlans')}</p>
            <p className="mt-1">{t('createFirstPlan')}</p>
          </div>
        )}
        {plans?.map((plan) => (
          <SettingsGroup key={plan.id} legend={plan.name} data-billing-plan={plan.id}>
            <p className="text-sm">
              {t('minimumPrice', {
                price: billingUserPrice(plan),
                minimum: plan.minimum_seats.toLocaleString(locale),
              })}
            </p>
            <p className="mt-2 text-sm text-text-2">
              {t('planRates', {
                storage: plan.storage_gb_per_seat.toLocaleString(locale),
                calls: plan.api_calls_per_seat.toLocaleString(locale),
                minimum: plan.minimum_storage_gb.toLocaleString(locale),
                storagePrice: billingMoney(plan.storage_block_price_cents, plan.currency),
                callsPrice: billingMoney(plan.api_block_price_cents, plan.currency),
                blockSize: plan.api_block_size.toLocaleString(locale),
              })}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <MakeDefault
                plan={plan}
                isDefault={defaultId === plan.id}
                busy={busy}
                onConfirm={(refuse) =>
                  write(async () => {
                    await sendMutation(api.adminBilling.setDefaultPlan, { plan_id: plan.id })
                    setMessage({ key: 'defaultChanged', name: plan.name })
                  }, refuse)
                }
              />
              {!plan.polar_product_id && (
                <p className="text-sm text-text-2">{t('noPaymentProduct')}</p>
              )}
            </div>
            {!plan.polar_product_id && (
              <ConnectPlan
                busy={busy}
                onConnect={(ids) =>
                  write(async () => {
                    await runAction(api.billingActions.connectPlan, {
                      plan_id: plan.id,
                      ...ids,
                    })
                    setMessage({ key: 'connected', name: plan.name })
                  })
                }
              />
            )}
          </SettingsGroup>
        ))}
      </SettingsSection>
      <SettingsSection title={t('createImmutablePlan')} description={t('immutableDescription')}>
        <form onSubmit={create}>
          <SettingsField label={t('planName')} hint={t('planNameHint')}>
            <LimitedInput
              data-billing-plan-name
              aria-label={t('planName')}
              limit={LIMITS.planName}
              required
              value={form.name}
              disabled={busy}
              onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))}
              className="w-full bg-surface-1"
            />
          </SettingsField>
          <SettingsField label={t('currency')}>
            <NativeSelect
              aria-label={t('currency')}
              value={form.currency}
              disabled={busy}
              onChange={(event) => setForm((value) => ({ ...value, currency: event.target.value }))}
            >
              {PLAN_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code.toUpperCase()}
                </option>
              ))}
            </NativeSelect>
          </SettingsField>
          <SettingsGroup legend={t('monthlyUsers')}>
            {field('seatPrice', t('userPrice'), { number: true, min: 0.01, step: '0.01' })}
            {field('minimumSeats', t('minimumUsers'), { number: true, min: 1 })}
          </SettingsGroup>
          <SettingsGroup legend={t('allowances')}>
            {field('storagePerSeat', t('includedGb'), { number: true, min: 0 })}
            {field('minimumStorage', t('minimumGb'), { number: true, min: 0 })}
            {field('callsPerSeat', t('includedCalls'), { number: true, min: 1 })}
            {field('storageBlockPrice', t('extraGbPrice'), {
              number: true,
              min: 0.01,
              step: '0.01',
            })}
            {field('apiBlockPrice', t('extraBlockPrice'), {
              number: true,
              min: 0.01,
              step: '0.01',
            })}
            {field('apiBlockSize', t('blockSize'), { number: true, min: 1 })}
          </SettingsGroup>
          <SettingsGroup legend={t('polarConfig')} description={t('polarConfigHint')}>
            {field('polarProduct', t('productId'))}
            {field('apiMeter', t('apiMeterId'))}
            {field('storageMeter', t('storageMeterId'))}
          </SettingsGroup>
          <div className="mt-6">
            <Button
              type="submit"
              data-create-billing-plan
              disabled={busy || !form.name.trim() || overLimit(LIMITS.planName, form.name)}
            >
              {busy ? t('saving') : t('createPlan')}
            </Button>
          </div>
        </form>
      </SettingsSection>
    </div>
  )
}

/** A plan's default line, or the question that makes a connected plan the
 * default for new customers. The question waits for the change and shows
 * its refusal, then closes once the catalogue has reloaded. A change sent
 * just before the connection dropped waits for the reconnect, as Convex
 * sends it again, and the question waits with it: the console sends no
 * other change meanwhile (admin/convex). It stays mounted as its button
 * gives way to the default line, so it fades, and focus then goes to that
 * line. */
function MakeDefault({
  plan,
  isDefault,
  busy,
  onConfirm,
}: {
  plan: BillingPlan
  isDefault: boolean
  busy: boolean
  /** makes the plan the default, giving a refusal to `refuse`, and answers
      whether it landed */
  onConfirm: (refuse: (refusal: Refusal) => void) => Promise<boolean>
}) {
  const t = useText('adminOps')
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<Refusal | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  // a reload while it waits for nothing that shows the plan as the default,
  // or archived, ends the question
  if (open && !saving && (isDefault || plan.archived)) setOpen(false)
  // Cancel clears the refusal, and the change clears saving, as the dialog
  // closes. It shows them until it has faded.
  const shown = useClosingWords(open, { error, saving })
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return
        setOpen(next)
        setError(null)
      }}
    >
      {isDefault ? (
        <p ref={status} tabIndex={-1} className="text-sm font-semibold">
          {t('defaultPlan')}
        </p>
      ) : plan.archived ? (
        <p ref={status} tabIndex={-1} className="text-sm text-text-2">
          {t('archived')}
        </p>
      ) : (
        <AlertDialogTrigger asChild>
          <Button
            ref={opener}
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !plan.polar_product_id}
          >
            {t('useForNew')}
          </Button>
        </AlertDialogTrigger>
      )}
      <AlertDialogContent
        size="sm"
        onCloseAutoFocus={(event) => {
          if (opener.current?.isConnected) return
          event.preventDefault()
          restoreFocus(status.current)
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('makeDefaultQuestion', { name: plan.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('defaultDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        {shown.error && (
          <p role="alert" className="text-sm text-danger">
            {billingError(shown.error.cause)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={shown.saving}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction
            data-make-default
            disabled={shown.saving}
            onClick={(event) => {
              event.preventDefault()
              setSaving(true)
              setError(null)
              void onConfirm(setError).then((landed) => {
                setSaving(false)
                if (landed) setOpen(false)
              })
            }}
          >
            {shown.saving ? t('saving') : t('makeDefault')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ConnectPlan({
  busy,
  onConnect,
}: {
  busy: boolean
  onConnect: (ids: {
    polar_product_id: string
    api_meter_id: string
    storage_meter_id: string
  }) => Promise<unknown>
}) {
  const t = useText('adminOps')
  const [product, setProduct] = useState('')
  const [apiMeter, setApiMeter] = useState('')
  const [storageMeter, setStorageMeter] = useState('')
  useUpdateBlocker(!!product || !!apiMeter || !!storageMeter)
  return (
    <form
      className="mt-4"
      onSubmit={(event) => {
        event.preventDefault()
        void onConnect({
          polar_product_id: product.trim(),
          api_meter_id: apiMeter.trim(),
          storage_meter_id: storageMeter.trim(),
        })
      }}
    >
      <SettingsField label={t('productId')} hint={t('productHint')}>
        <Input
          aria-label={t('connectProductId')}
          value={product}
          onChange={(event) => setProduct(event.target.value)}
          disabled={busy}
          required
          className="w-full bg-surface-1"
        />
      </SettingsField>
      <SettingsField label={t('apiMeterId')}>
        <Input
          aria-label={t('connectApiMeterId')}
          value={apiMeter}
          onChange={(event) => setApiMeter(event.target.value)}
          disabled={busy}
          required
          className="w-full bg-surface-1"
        />
      </SettingsField>
      <SettingsField label={t('storageMeterId')}>
        <Input
          aria-label={t('connectStorageMeterId')}
          value={storageMeter}
          onChange={(event) => setStorageMeter(event.target.value)}
          disabled={busy}
          required
          className="w-full bg-surface-1"
        />
      </SettingsField>
      <Button
        type="submit"
        variant="outline"
        disabled={busy || !product.trim() || !apiMeter.trim() || !storageMeter.trim()}
      >
        {t('connectProduct')}
      </Button>
    </form>
  )
}
