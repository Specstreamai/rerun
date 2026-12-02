// A short name for a longer text: the same text always gives the same one.
export function digestOf(text: string): string {
    let hash = 5381
    for (let index = 0; index < text.length; index++) hash = ((hash * 33) ^ text.charCodeAt(index)) | 0
    return (hash >>> 0).toString(36)
}
