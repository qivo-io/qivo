import { describe, expect, it } from 'vitest'
import { matchLocale } from './locales'

describe('matchLocale', () => {
  const available = ['en', 'ja', 'ko', 'nb', 'zh-Hans', 'zh-Hant']

  it('prefers an exact catalog after normalizing case and ignoring formatting extensions', () => {
    expect(matchLocale(['pt-br-u-nu-latn'], ['pt-PT', 'pt-BR'])).toBe('pt-BR')
  })

  it('uses the European Portuguese catalog for Portuguese hints only when available', () => {
    const withPortuguese = [...available, 'pt-PT']
    expect(matchLocale(['pt'], withPortuguese)).toBe('pt-PT')
    expect(matchLocale(['pt-PT'], withPortuguese)).toBe('pt-PT')
    expect(matchLocale(['pt-BR', 'ja'], withPortuguese)).toBe('pt-PT')
    expect(matchLocale(['pt-AO'], withPortuguese)).toBe('pt-PT')
    expect(matchLocale(['pt-BR'], available)).toBe('en')
  })

  it('skips malformed and unavailable choices, trying each shared catalog before the next choice', () => {
    expect(matchLocale(['ja_JP', 'fr', 'ko-KR', 'ja'], available)).toBe('ko')
  })

  it('uses the requested Chinese script, inferring it from the region only when absent', () => {
    expect(matchLocale(['zh-HK', 'ja-JP'], available)).toBe('zh-Hant')
    expect(matchLocale(['zh-TW'], available)).toBe('zh-Hant')
    expect(matchLocale(['zh-CN'], available)).toBe('zh-Hans')
    expect(matchLocale(['zh-SG'], available)).toBe('zh-Hans')
    expect(matchLocale(['zh-Hans-HK'], available)).toBe('zh-Hans')
    expect(matchLocale(['zh-Hant-CN'], available)).toBe('zh-Hant')
  })

  it('continues down the list when the requested Chinese script is unavailable', () => {
    expect(matchLocale(['zh-HK', 'ja-JP'], ['zh', 'zh-Hans', 'ja', 'en'])).toBe('ja')
  })

  it('falls back to English without treating Nynorsk as Bokmål', () => {
    expect(matchLocale(['nn-NO'], available)).toBe('en')
    expect(matchLocale(['nb-NO'], available)).toBe('nb')
  })
})
