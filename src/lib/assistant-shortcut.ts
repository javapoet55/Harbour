type Shortcut = { prompt?: string; contextActionId?: string };
let pending: Shortcut | undefined;

export function queueAssistantShortcut(shortcut?: Shortcut) {
  pending = shortcut;
}

export function takeAssistantShortcut() {
  const shortcut = pending;
  pending = undefined;
  return shortcut;
}
