// The browser writes its time zone here, so a date the server formats reads the same once the
// client hydrates it.
export const TIME_ZONE_COOKIE = 'rerun-tz'

// Chrome and Safari still list zones under the names the time zone database has since replaced, so a
// search for "Kolkata" or "Kyiv" found nothing. The current name is shown and saved (Intl and croner
// both read it); the old one stays searchable.
const CURRENT_ZONE_NAMES: Record<string, string> = {
    'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
    'America/Catamarca': 'America/Argentina/Catamarca',
    'America/Cordoba': 'America/Argentina/Cordoba',
    'America/Godthab': 'America/Nuuk',
    'America/Indianapolis': 'America/Indiana/Indianapolis',
    'America/Jujuy': 'America/Argentina/Jujuy',
    'America/Louisville': 'America/Kentucky/Louisville',
    'America/Mendoza': 'America/Argentina/Mendoza',
    'Asia/Calcutta': 'Asia/Kolkata',
    'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Rangoon': 'Asia/Yangon',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh',
    'Atlantic/Faeroe': 'Atlantic/Faroe',
    'Europe/Kiev': 'Europe/Kyiv',
    'Pacific/Enderbury': 'Pacific/Kanton',
    'Pacific/Ponape': 'Pacific/Pohnpei',
    'Pacific/Truk': 'Pacific/Chuuk',
}

export function currentZoneName(zone: string): string {
    return CURRENT_ZONE_NAMES[zone] ?? zone
}

export type ZoneOption = { zone: string; formerNames: string[] }

export function zoneOptions(supported: readonly string[]): ZoneOption[] {
    const formerNames = new Map<string, string[]>()
    for (const name of ['UTC', ...supported]) {
        const zone = currentZoneName(name)
        const former = formerNames.get(zone) ?? []
        if (name !== zone) former.push(name)
        formerNames.set(zone, former)
    }
    return [...formerNames].map(([zone, former]) => ({ zone, formerNames: former })).sort((a, b) => a.zone.localeCompare(b.zone))
}
