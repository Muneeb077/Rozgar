/**
 * Human labels for contract enums. Typed as `Record<Enum, string>`, so a value added to a contract
 * fails the renderer typecheck until it gets a label (the renderer imports contract *types* only).
 */
import type {
  ApplicationStatus,
  Channel,
  Level,
  Province,
  RemoteType,
  RoleFamily,
  SourceId,
} from '../../../shared/contracts';

export const ROLE_FAMILY_LABELS: Record<RoleFamily, string> = {
  tech: 'Tech',
  sales: 'Sales',
  admin: 'Admin',
  business_other: 'Business, other',
};

export const LEVEL_LABELS: Record<Level, string> = {
  intern: 'Intern',
  new_grad: 'New grad',
  junior: 'Junior',
  mid: 'Mid',
  senior: 'Senior',
  unknown: 'Level not stated',
};

export const REMOTE_LABELS: Record<RemoteType, string> = {
  remote_ca: 'Remote (Canada)',
  hybrid: 'Hybrid',
  onsite: 'On site',
  unknown: 'Work mode not stated',
};

export const SOURCE_LABELS: Record<SourceId, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  adzuna: 'Adzuna',
  jooble: 'Jooble',
  // M5-2 (sources added by M5-0).
  smartrecruiters: 'SmartRecruiters',
  workable: 'Workable',
  recruitee: 'Recruitee',
  workday: 'Workday',
};

export const PROVINCE_LABELS: Record<Province, string> = {
  AB: 'Alberta',
  BC: 'British Columbia',
  MB: 'Manitoba',
  NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia',
  NT: 'Northwest Territories',
  NU: 'Nunavut',
  ON: 'Ontario',
  PE: 'Prince Edward Island',
  QC: 'Quebec',
  SK: 'Saskatchewan',
  YT: 'Yukon',
};

export const CHANNEL_LABELS: Record<Channel, string> = {
  ats_form: 'Application form',
  email: 'Email (Gmail draft)',
  prepare_only: 'Apply on the site yourself',
};

export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  queued: 'Queued',
  prepared: 'Prepared',
  filled: 'Filled, not submitted',
  Applied: 'Applied',
  Interview: 'Interview',
  Rejected: 'Rejected',
  Offer: 'Offer',
  Withdrawn: 'Withdrawn',
  'No response': 'No response',
};

/** Keys of a label record, in declaration order. */
export function keysOf<K extends string>(labels: Record<K, string>): K[] {
  return Object.keys(labels) as K[];
}
