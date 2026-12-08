const key = 'weknora_nimi_account_context'
export const WEKNORA_BUSINESS_ACCOUNT_CHANGED = 'weknora-business-account-changed'

export function changeBusinessAccountContext() {
  if (!localStorage.getItem(key)) return
  localStorage.setItem(key, crypto.randomUUID())
  window.dispatchEvent(new Event(WEKNORA_BUSINESS_ACCOUNT_CHANGED))
}
