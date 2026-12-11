export function performanceRequirement(
  mode: string,
  hasPortrait: boolean,
  hasPartner: boolean,
  direction: string,
): string | null {
  if (mode === 'camera-transform') {
    return direction.trim() ? null : 'Describe the camera edit.';
  }
  if (mode === 'partner' && !hasPartner) return 'Choose a partner or add one in Nimi Home.';
  if (!hasPortrait) return 'Choose a portrait.';
  if (mode === 'hosted-conversation' && !direction.trim()) return 'Describe the character and how they speak.';
  return null;
}
