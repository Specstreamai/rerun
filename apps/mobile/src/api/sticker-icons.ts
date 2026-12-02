import { mobileApi } from '@rerun/contracts'

import { ApiError, hub } from '@/api/client'

type Caller = { accessToken: string; workspaceId: number }

// The icon a sticker names, as an SVG document drawn in currentColor; null when the pack of the
// install has no icon of that name.
export async function fetchStickerIcon(caller: Caller, name: string): Promise<string | null> {
    try {
        return (await hub(mobileApi.getStickerIcon, { ...caller, params: { name } })).svg
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
    }
}
