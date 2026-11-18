/**
 * "Open resume PDF" / "Open cover-letter PDF" (B3-A07): asks main to open the generated PDF of this
 * application in the system's PDF viewer (`applications.openArtifact`). Main picks and checks the
 * file; the renderer only names the application and the kind.
 */
import { Button, call, useAction, useToast } from '../../ui';

const LABEL = { resume_pdf: 'Open resume PDF', cover_letter_pdf: 'Open cover-letter PDF' } as const;

/** `failedAts` (B3-09): the resume PDF that failed the ATS check, opened for viewing only. */
export function OpenPdfButton({ applicationId, kind, failedAts = false }: { applicationId: number; kind: keyof typeof LABEL; failedAts?: boolean }) {
  const toast = useToast();
  const open = useAction(() => call('applications.openArtifact', { applicationId, kind }), {
    onError: (e) => toast({ tone: 'error', message: e.message }),
  });
  return (
    <Button size="sm" variant="secondary" icon="external" busy={open.pending} onClick={() => void open.run()} data-testid={`open-${kind}`}>
      {failedAts ? 'Open the PDF that failed the ATS check' : LABEL[kind]}
    </Button>
  );
}
