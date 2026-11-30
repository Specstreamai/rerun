import { REDUCE_MOTION_ATTRIBUTE, REDUCE_MOTION_STORAGE_KEY } from './reduce-motion-keys'

// Puts the setting saved on this device back on <html> before the first paint, so a board that loads
// with Reduce motion on never starts moving.
const SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(REDUCE_MOTION_STORAGE_KEY)})==='1')document.documentElement.setAttribute(${JSON.stringify(REDUCE_MOTION_ATTRIBUTE)},'')}catch(e){}`

export function ReduceMotionBootstrap() {
    return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
}
