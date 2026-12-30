export const manualMeterPattern = /^(?:[1-9]|[1-5]\d|6[0-4])\/(?:1|2|4|8|16|32)$/;

export function normalizeMeter(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || /^(?:detect|auto)$/i.test(trimmed)) return 'auto';
  const meter = trimmed.replace(/\s*\/\s*/, '/');
  return manualMeterPattern.test(meter) ? meter : undefined;
}
