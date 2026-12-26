// Some IMEs clear isComposing just before the keydown that accepts a candidate.
export function isComposing(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) {
  return event.isComposing || event.keyCode === 229;
}
