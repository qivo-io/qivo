/* What this page load knows about a checkout beyond the screen that learned
   it, which is that it came back from a finished one, or why one that the
   organization form asked for did not open. Both last until the page
   reloads. */

// the address segment of the organization whose checkout finished
let returned: string | null = null
let failure: { orgId: string; message: string } | null = null

/** Notes that this page load came back from a finished checkout of the
    organization whose address segment, after /app/, is `segment`. Polar's
    success address carries `?checkout=complete` (convex/billingActions.ts
    checkout), which the sign-in gate takes off the address before the
    workspace rewrites it. */
export function noteCheckoutReturn(segment: string) {
  returned = segment
}

/** Whether this page load came back from a finished checkout of the
    organization with address `slug`. */
export const returnedFromCheckout = (slug: string) =>
  returned !== null && returned === encodeURIComponent(slug)

/** Forgets the return, once its confirmation has shown. */
export function endCheckoutReturn() {
  returned = null
}

/** Keeps why the checkout of a new organization `orgId` did not open, for
    Billing to say. */
export function noteCheckoutFailure(orgId: string, message: string) {
  failure = { orgId, message }
}

/** Why the checkout of organization `orgId` did not open, or ''. */
export const checkoutFailure = (orgId: string) => (failure?.orgId === orgId ? failure.message : '')

export function clearCheckoutFailure() {
  failure = null
}
