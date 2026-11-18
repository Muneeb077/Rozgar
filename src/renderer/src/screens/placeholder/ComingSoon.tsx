import { EmptyState, Screen } from '../../ui';

/** Placeholder for screens later M3 cards build (content, profile, settings). */
export function ComingSoon({ title, what }: { title: string; what: string }) {
  return (
    <Screen title={title}>
      <EmptyState title="This screen is not built yet." icon="info">
        <p>{what}</p>
      </EmptyState>
    </Screen>
  );
}
