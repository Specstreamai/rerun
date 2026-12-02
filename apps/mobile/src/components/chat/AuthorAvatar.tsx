import type { AuthorProfile } from '@rerun/contracts'
import { Image } from 'expo-image'
import { useState } from 'react'
import { View } from 'react-native'

import { AppText } from '@/components/ui/AppText'
import { brand, fonts, withAlpha } from '@/theme/tokens'

const SIZE = 28

// The web's `CardAvatar` tints: the initials sit on one of five, hashed from the name.
const TINTS = [brand.base, '#0891b2', '#16a34a', '#ea580c', '#db2777']

function initialsOf(name: string): string {
    return name
        .split(/[\s@._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map(part => part[0]?.toUpperCase())
        .join('')
}

function tintOf(name: string): string {
    let hash = 0
    for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0
    return TINTS[Math.abs(hash) % TINTS.length]
}

// A person's face: their photo, or their initials on a tint of their own. Alone in its file, so a
// composer or the inbox draws it without the conversation's sign-in and naming hooks.
export function AuthorAvatar({ author, size = SIZE }: { author: AuthorProfile; size?: number }) {
    const [broken, setBroken] = useState(false)
    if (author.photo && !broken) return <Image source={{ uri: author.photo }} contentFit="cover" onError={() => setBroken(true)} style={{ width: size, height: size, borderRadius: size / 2 }} />
    const tint = tintOf(author.name)
    return (
        <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: withAlpha(tint, 0.15) }}>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 11, lineHeight: 14, color: tint }}>{initialsOf(author.name)}</AppText>
        </View>
    )
}
