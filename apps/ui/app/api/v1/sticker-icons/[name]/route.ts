import { ApiError, apiRoute } from '@/app/api/v1/_lib/api-route'
import { loadStickerIconSvg } from '@rerun/cloud/sticker-icons'
import { mobileApi } from '@rerun/contracts'

// An icon of the pack never changes under its name: the app keeps it a week.
const CACHE_CONTROL = 'private, max-age=604800'

export const GET = apiRoute(mobileApi.getStickerIcon, { auth: 'user' }, async ({ params }) => {
    const svg = await loadStickerIconSvg(params.name)
    if (!svg) throw new ApiError(404, 'Unknown sticker icon')
    return Response.json({ svg }, { headers: { 'Cache-Control': CACHE_CONTROL } })
})
