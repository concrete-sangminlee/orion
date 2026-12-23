/** Marks the element around the JSON tree view. */
export const JSON_TREE_ATTRIBUTE = 'data-json-tree'

/**
 * Finish a value being edited in the JSON tree. It reaches the buffer when its
 * field loses focus, which saving or closing with a shortcut does not cause.
 */
export function commitJsonTreeEdit(): void {
  const field = document.activeElement
  // Not the filter box above the tree (the one with a placeholder): focus stays there.
  if (field instanceof HTMLInputElement && !field.placeholder && field.closest(`[${JSON_TREE_ATTRIBUTE}]`)) field.blur()
}
