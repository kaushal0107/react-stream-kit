/** Encode one Server-Sent Event. Multi-line data becomes multiple `data:` lines. */
export function formatEvent({ id, event, data }: { id?: string; event?: string; data: string }) {
  let out = '';
  if (id !== undefined) out += `id: ${id}\n`;
  if (event !== undefined) out += `event: ${event}\n`;
  for (const line of data.split('\n')) out += `data: ${line}\n`;
  return `${out}\n`;
}
