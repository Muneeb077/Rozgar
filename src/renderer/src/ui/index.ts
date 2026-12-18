/**
 * Rozgar's renderer design system and plumbing (M3-1). Screens import from here only; see README.md.
 */
export { bridge, call, friendlyMessage, refreshNotices, toUiError, useAction, useIpc, useLatest, UiError } from './ipc';
export type { UiErrorCode, UseActionResult, UseIpcOptions, UseIpcResult } from './ipc';
export { Button, Checkbox, Field, Select, TextArea, TextInput } from './controls';
export type { ButtonProps, ButtonVariant, CheckboxProps, FieldProps, FieldRenderProps, SelectOption, SelectProps } from './controls';
export { Badge, Card, Chip, EmptyState, ErrorState, Facts, ScoreMeter, scoreBand, Spinner, StatusBadge, statusTone } from './display';
export type { CardProps, ScoreBand, Tone } from './display';
export { ConfirmDialog, Dialog } from './Dialog';
export type { ConfirmDialogProps, DialogProps } from './Dialog';
export { Icon } from './Icon';
export type { IconName } from './Icon';
export { Table } from './Table';
export type { Column, TableProps } from './Table';
export { Tabs } from './Tabs';
export type { TabDef, TabsProps } from './Tabs';
export { ToastProvider, useToast } from './Toast';
export type { ToastInput, ToastTone } from './Toast';
export { Screen } from './Screen';
export type { ScreenProps } from './Screen';
export { navRoutes, RouteOutlet, RouterProvider, useNavigationGuard, useRouter } from './router';
export type { RouteDef, RouteId, RouteLocation, RouteTable } from './router';
export { dismissNotice, GOOGLE_THIRD_PARTY_ACCESS_URL, loadNotices, NoticeBar } from './notices';
export type { AppNotice, NoticeAction } from './notices';
export { openExternal } from './external';
export { useDebouncedValue } from './hooks';
export * from './labels';
export * from './text';
