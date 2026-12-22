import type { KeyboardEvent } from 'react'

/**
 * Whether a key press belongs to an input method that is still composing.
 * Enter then only commits the syllable (Korean, Japanese, Chinese); acting on
 * it would submit the field without that syllable, or leave it behind.
 */
export function isImeComposing(e: KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229
}
