import type { IpcHandlers } from '../ipc/router';
import type { NoticeService } from './service';

export { cloudProviderOf, type CloudCheckEnv, type CloudProvider } from './cloud';
export { createNoticeStore, writePendingNotices, MAX_NOTICES, PENDING_NOTICES_FILE, type NoticeStore, type NoticeStoreDeps } from './store';
export {
  createNoticeService,
  defaultCloudEnv,
  gmailNotRevokedNotice,
  NOTICE_MESSAGES,
  type NoticeService,
  type NoticeServiceDeps,
} from './service';

/** `app.notices` (undismissed, oldest first) and `app.dismissNotice` (unknown ids are ignored). */
export function registerNoticeHandlers(handlers: IpcHandlers, { notices }: { notices: Pick<NoticeService, 'list' | 'dismiss'> }): void {
  handlers['app.notices'] = () => notices.list();
  handlers['app.dismissNotice'] = ({ id }) => {
    notices.dismiss(id);
    return { ok: true as const };
  };
}
