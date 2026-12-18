/**
 * The route table. To add a screen (M3-2 … M3-5): put it under `screens/<name>/`, add its params to
 * `RouteParamMap` (`undefined` = no params) and one entry to `ROUTES`. Give it `nav` only if it
 * belongs in the sidebar. The typecheck fails until every id in the map has an entry.
 */
import type { RouteTable } from './ui';
import { ReviewScreen } from './screens/review/ReviewScreen';
import { ApplicationsScreen } from './screens/applications/ApplicationsScreen';
import { ApplicationScreen } from './screens/application';
import { ContentScreen } from './screens/content/ContentScreen';
import { ProfileScreen } from './screens/profile/ProfileScreen';
import { SettingsScreen } from './screens/settings';
import type { SectionKey as SettingsSection } from './screens/settings/model';
import { OnboardingScreen } from './screens/onboarding/OnboardingScreen';
import { WatchlistScreen } from './screens/watchlist';

export interface RouteParamMap {
  review: undefined;
  /** M5-4: watched companies and careers-page change alerts (the M5-3 app notice opens it). */
  watchlist: undefined;
  applications: undefined;
  content: undefined;
  profile: undefined;
  /** `section` opens one tab (e.g. "ai" from the empty queue, B3-A01). */
  settings: { section?: SettingsSection } | undefined;
  /**
   * One application's review screen (M3-2). From the review queue's Prepare: `{ jobId }` (nothing
   * prepared yet). From the applications list: `{ applicationId }` (and its `jobId`).
   */
  application: { jobId?: number; applicationId?: number };
  /** First-run setup (M3-5, no nav): the app opens here until the user finishes it. */
  onboarding: undefined;
}

export const ROUTES: RouteTable = {
  review: {
    id: 'review',
    title: 'Review queue',
    nav: { label: 'Review', order: 10, icon: 'flag' },
    render: () => <ReviewScreen />,
  },
  watchlist: {
    id: 'watchlist',
    title: 'Watchlist',
    nav: { label: 'Watchlist', order: 15, icon: 'globe' },
    render: () => <WatchlistScreen />,
  },
  applications: {
    id: 'applications',
    title: 'Applications',
    nav: { label: 'Applications', order: 20, icon: 'plane' },
    render: () => <ApplicationsScreen />,
  },
  content: {
    id: 'content',
    title: 'Content',
    nav: { label: 'Content', order: 30, icon: 'doc' },
    render: () => <ContentScreen />,
  },
  profile: {
    id: 'profile',
    title: 'Profile',
    nav: { label: 'Profile', order: 40, icon: 'user' },
    render: () => <ProfileScreen />,
  },
  settings: {
    id: 'settings',
    title: 'Settings',
    nav: { label: 'Settings', order: 50, icon: 'sliders' },
    render: (params) => <SettingsScreen section={params?.section} />,
  },
  application: {
    id: 'application',
    title: 'Application',
    render: (params) => <ApplicationScreen {...params} />,
  },
  onboarding: {
    id: 'onboarding',
    title: 'Set up Rozgar',
    render: () => <OnboardingScreen />,
  },
};
