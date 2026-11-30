// Kept out of a 'use client' module: ReduceMotionBootstrap, a server component, writes them into its
// inline script, and a client module would hand it `undefined` instead.
export const REDUCE_MOTION_ATTRIBUTE = 'data-reduce-motion'

export const REDUCE_MOTION_STORAGE_KEY = 'rerun.reduce-motion'
