import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import { KeyTestRateLimitedError, type KeyTester } from './keytest';

export interface KeyTestHandlerDeps {
  tester: KeyTester;
}

/** Registers `secrets.test` (M2-4). Not reauth-gated: it changes nothing and returns no secret. */
export function registerKeyTestHandlers(handlers: IpcHandlers, { tester }: KeyTestHandlerDeps): void {
  handlers['secrets.test'] = async ({ name }) => {
    try {
      return await tester.test(name);
    } catch (err) {
      if (err instanceof KeyTestRateLimitedError) throw new IpcHandlerError(err.message);
      throw new IpcHandlerError('The connection test failed. Try again.');
    }
  };
}
