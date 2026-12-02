// The refresh token among what an admin pasted from api.slack.com/apps, which shows the access token
// (`xoxe.xoxp-…`) above its refresh token (`xoxe-…`). Only the refresh token is kept: the access
// token dies within 12 hours and the first rotation hands a new one back.
export function refreshTokenIn(pasted: string): string | null {
    const found = pasted.match(/(?<![.\w-])xoxe-\d+-[A-Za-z0-9-]{20,}/)
    return found ? found[0] : null
}
