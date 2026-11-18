import { call } from './ipc';

/**
 * Opens an https link in the user's browser through main (`app.openExternal`: scheme check, rate
 * limit, confirmation for unknown hosts). The renderer never opens windows or navigates itself.
 * Resolves to false when the user declined main's confirmation.
 */
export async function openExternal(url: string): Promise<boolean> {
  const { opened } = await call('app.openExternal', { url });
  return opened;
}
