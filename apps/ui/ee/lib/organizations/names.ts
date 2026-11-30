// What its clients call the product. Mirrors the check of `organizations.name`: the name is written
// inside translated sentences, so nothing an ICU message or a markup would read as its own.
export const ORGANIZATION_NAME_MAX = 40
const FORBIDDEN_IN_NAME = /[{}<>#|\p{Cc}]/u

export function isOrganizationName(raw: string): boolean {
    const name = raw.trim()
    return name.length >= 1 && name.length <= ORGANIZATION_NAME_MAX && !FORBIDDEN_IN_NAME.test(name)
}
