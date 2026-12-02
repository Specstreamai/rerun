import { describe, expect, it } from 'vitest'
import { preferredLanguage, shownLanguage } from './language'

const request = (headers: Record<string, string>) => new Headers(headers)

describe('shownLanguage', () => {
    // RER-463: the app picked up French from the device's cookie while Chrome put English first.
    it('names the language the app is shown in, the device choice before the browser', () => {
        expect(shownLanguage(request({ cookie: 'sb-x-auth-token=abc; NEXT_LOCALE=fr; other=1', 'accept-language': 'en-US,en;q=0.9,fr;q=0.8' }))).toBe('French')
        expect(shownLanguage(request({ cookie: 'NEXT_LOCALE=zh-TW' }))).toBe('Traditional Chinese (Taiwan)')
        expect(shownLanguage(request({ cookie: 'NEXT_LOCALE=ko' }))).toBe('Korean')
        expect(shownLanguage(request({ cookie: 'NEXT_LOCALE=ro' }))).toBe('Romanian')
        expect(shownLanguage(request({ cookie: 'NEXT_LOCALE=uk' }))).toBe('Ukrainian')
        expect(shownLanguage(request({ cookie: 'NEXT_LOCALE=nl' }))).toBe('Dutch')
    })

    it('falls back on the browser when the device chose nothing it has a pack for', () => {
        expect(shownLanguage(request({ 'accept-language': 'es-ES,es;q=0.9' }))).toBe('Spanish')
        expect(shownLanguage(request({ cookie: 'NEXT_LOCALE=xx', 'accept-language': 'de' }))).toBe('German')
        expect(shownLanguage(request({ cookie: 'MY_NEXT_LOCALE=fr', 'accept-language': 'de' }))).toBe('German')
    })

    // A browser language with no pack is not the one the app is shown in.
    it('skips a browser language the app has no pack for, as the app does', () => {
        expect(shownLanguage(request({ 'accept-language': 'it-IT,it;q=0.9,fr;q=0.8' }))).toBe('French')
        expect(shownLanguage(request({ 'accept-language': 'it,en' }))).toBe('English')
        expect(shownLanguage(request({ 'accept-language': 'it' }))).toBe('English')
    })

    it('has no guess when neither says', () => {
        expect(shownLanguage(request({}))).toBeNull()
    })
})

describe('preferredLanguage', () => {
    it('names the first language of the header in English, ignoring the region and the weight', () => {
        expect(preferredLanguage('fr-FR,fr;q=0.9,en;q=0.8')).toBe('French')
        expect(preferredLanguage(' de;q=0.7 , en')).toBe('German')
    })

    it('names Chinese with the script of its pack, and a language without a pack all the same', () => {
        expect(preferredLanguage('zh-TW,zh;q=0.9')).toBe('Traditional Chinese (Taiwan)')
        expect(preferredLanguage('zh-HK')).toBe('Traditional Chinese (Taiwan)')
        expect(preferredLanguage('zh-CN')).toBe('Simplified Chinese')
        expect(preferredLanguage('it-IT')).toBe('Italian')
        expect(preferredLanguage('ko-KR,ko;q=0.9')).toBe('Korean')
        expect(preferredLanguage('ro-RO,ro;q=0.9')).toBe('Romanian')
        expect(preferredLanguage('uk-UA,uk;q=0.9')).toBe('Ukrainian')
        expect(preferredLanguage('nl-NL,nl;q=0.9')).toBe('Dutch')
    })

    it('skips empty entries', () => {
        expect(preferredLanguage(', ,es')).toBe('Spanish')
    })

    it('has no guess without a header or with a malformed tag', () => {
        expect(preferredLanguage(null)).toBeNull()
        expect(preferredLanguage(undefined)).toBeNull()
        expect(preferredLanguage('')).toBeNull()
        expect(preferredLanguage('!!')).toBeNull()
    })
})
