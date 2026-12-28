const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'
export const MICROSOFT_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const workMicrosoftTenant = (tenant: string) =>
  MICROSOFT_GUID.test(tenant) && tenant.toLowerCase() !== PERSONAL_TENANT
