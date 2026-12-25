// Rounds before it selects the unit, so 999.6 gives "1.0k" and 9950 gives "10k".
export function formatTokens(tokens: number) {
  const rounded = Math.round(tokens);
  if (rounded < 1000) return `${rounded}`;
  const tenths = Math.round(tokens / 100);
  return tenths < 100 ? `${(tenths / 10).toFixed(1)}k` : `${Math.round(tokens / 1000)}k`;
}
