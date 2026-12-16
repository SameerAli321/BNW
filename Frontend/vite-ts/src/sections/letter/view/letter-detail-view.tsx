import { useState } from 'react';
import { useBoolean } from 'minimal-shared/hooks';

import Grid from '@mui/material/Grid';
import Card from '@mui/material/Card';
import Alert from '@mui/material/Alert';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import CardHeader from '@mui/material/CardHeader';
import Typography from '@mui/material/Typography';

import { paths } from 'src/routes/paths';
import { useParams } from 'src/routes/hooks';

import { DashboardContent } from 'src/layouts/dashboard';
import {
  updateLetter,
  useGetLetter,
  ceoSignLetter,
  previewLetter,
  downloadLetterPdf,
  submitLetterToCeo,
  fetchLetterPdfBlob,
  employeeSignLetter,
  sendLetterToEmployee,
  requestLetterChanges,
  useGetLetterTemplateFields,
} from 'src/actions/letters';

import { toast } from 'src/components/snackbar';
import { Iconify } from 'src/components/iconify';
import { EmptyContent } from 'src/components/empty-content';
import { PdfViewerDialog } from 'src/components/pdf-viewer';
import { LoadingScreen } from 'src/components/loading-screen';
import { CustomBreadcrumbs } from 'src/components/custom-breadcrumbs';

import { useAuthContext } from 'src/auth/hooks';

import { LetterTimeline } from '../letter-timeline';
import { LetterSignDialog } from '../letter-sign-dialog';
import { LetterStatusLabel } from '../letter-status-label';
import { LetterManualFields } from '../letter-manual-fields';
import { LetterEditTextDialog } from '../letter-edit-text-dialog';
import { LetterRequestChangesDialog } from '../letter-request-changes-dialog';
import { LetterSendToEmployeeDialog } from '../letter-send-to-employee-dialog';

// ----------------------------------------------------------------------

/**
 * Letter detail — fields, status, `events` timeline, `signatures`, PDF preview/download, and the
 * status-appropriate action buttons, each gated by BOTH the caller's role AND the letter's
 * current status per docs/API_CONTRACT_SPRINT3.md's endpoint table. Any authenticated caller can
 * attempt `GET /letters/:id` (HR/CEO/ADMIN or the subject themselves per the contract) — the
 * backend is the real gate; a fetch error here just shows an inline message, same pattern as the
 * Sprint 2 E-record page.
 */
/** Everything can be changed until the CEO signs; then the letter is locked (same rule as the backend). */
const EDITABLE_STATUSES: string[] = ['DRAFT', 'CHANGES_REQUESTED', 'PENDING_CEO'];

export function LetterDetailView() {
  const { id = '' } = useParams();
  const { user: currentAuthUser } = useAuthContext();
  const currentRole = currentAuthUser?.role ?? '';
  const currentUserId = currentAuthUser?.id;

  const { letter, letterLoading, letterError } = useGetLetter(id);
  const { fieldsSchema } = useGetLetterTemplateFields(letter?.templateId);

  const [editValues, setEditValues] = useState<Record<string, string> | null>(null);
  const [editNotes, setEditNotes] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);

  const signDialog = useBoolean();
  const requestChangesDialog = useBoolean();
  const sendToEmployeeDialog = useBoolean();
  const pdfViewer = useBoolean();
  const editTextDialog = useBoolean();

  if (letterLoading) {
    return (
      <DashboardContent>
        <LoadingScreen />
      </DashboardContent>
    );
  }

  if (letterError || !letter) {
    return (
      <DashboardContent>
        <CustomBreadcrumbs
          heading="Letter"
          links={[
            { name: 'Dashboard', href: paths.dashboard.root },
            { name: 'Letters', href: paths.dashboard.letters.root },
            { name: 'Not found' },
          ]}
          sx={{ mb: { xs: 3, md: 5 } }}
        />
        <EmptyContent filled title="Unable to load this letter" description="Either it doesn't exist, or you don't have permission to view it." sx={{ py: 10 }} />
      </DashboardContent>
    );
  }

  const isHrAdmin = currentRole === 'HR' || currentRole === 'ADMIN';
  const isCeo = currentRole === 'CEO';
  const isSelfSubject = !!currentUserId && currentUserId === letter.subjectUserId;

  // Fields, notes and the letter's wording can all be changed until the CEO signs; after that the
  // letter is locked.
  const canEdit = (isHrAdmin || isCeo) && EDITABLE_STATUSES.includes(letter.status);
  const canEditText = canEdit && letter.bodyHtml !== undefined;
  const isLocked = (isHrAdmin || isCeo) && !canEdit;
  // Once the wording has been rewritten, names and details are changed in the text itself.
  const canEditFields = canEdit && !letter.hasCustomBody;
  const latestCeoComment =
    letter.status === 'CHANGES_REQUESTED'
      ? ([...(letter.events ?? [])].reverse().find((e) => e.action === 'CHANGES_REQUESTED')
          ?.comment ?? null)
      : null;
  const canSubmitToCeo =
    isHrAdmin && (letter.status === 'DRAFT' || letter.status === 'CHANGES_REQUESTED');
  // The CEO can render / download at any status too, same as HR/Admin.
  const canPreview = isHrAdmin || isCeo;
  const canCeoAct = isCeo && letter.status === 'PENDING_CEO';
  const canSendToEmployee = isHrAdmin && letter.status === 'CEO_SIGNED';
  const canEmployeeSign = isSelfSubject && letter.status === 'SENT_TO_EMPLOYEE';
  const canDownload = letter.hasPdf;

  const hasAnyAction =
    canEdit || canPreview || canDownload || canCeoAct || canSendToEmployee || canEmployeeSign;

  // When nobody's role/the letter's current status gives the viewer anything to do (e.g. the CEO
  // looking at a letter they already signed, waiting on HR to send it on), say so explicitly
  // instead of just rendering an empty row of buttons — which reads as "the app is broken" rather
  // than "there's nothing for you to do right now".
  const waitingMessage = (() => {
    if (hasAnyAction) return null;
    switch (letter.status) {
      case 'DRAFT':
      case 'CHANGES_REQUESTED':
        return 'Being prepared by HR/Admin.';
      case 'PENDING_CEO':
        return 'Waiting for the CEO to review and sign.';
      case 'CEO_SIGNED':
        return `Signed by the CEO — waiting for HR/Admin to send it to the ${letter.isCandidate ? 'candidate' : 'employee'}.`;
      case 'SENT_TO_EMPLOYEE':
        if (letter.isCandidate) {
          return `Emailed to ${letter.subjectName} — they can sign once their employee account is created.`;
        }
        return isSelfSubject ? null : `Waiting for ${letter.subjectName} to sign.`;
      case 'SIGNED':
        return 'Fully signed by both the CEO and the employee.';
      default:
        return null;
    }
  })();

  const values = editValues ?? letter.fieldValues;

  const handleFieldChange = (key: string, value: string) => {
    setEditValues({ ...values, [key]: value });
  };

  const notesValue = editNotes ?? letter.notes ?? '';
  const hasEdits = !!editValues || editNotes !== null;

  const handleSaveText = (bodyHtml: string | null) =>
    updateLetter(letter.id, { fieldValues: letter.fieldValues, bodyHtml }).then(() => undefined);

  const handleSaveFields = async () => {
    if (!hasEdits) return;
    setSaving(true);
    try {
      await updateLetter(letter.id, {
        fieldValues: values,
        ...(editNotes !== null ? { notes: editNotes } : {}),
      });
      toast.success('Saved!');
      setEditValues(null);
      setEditNotes(null);
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : 'Save failed!');
    } finally {
      setSaving(false);
    }
  };

  const handlePreview = async () => {
    setBusy(true);
    try {
      await previewLetter(letter.id);
      toast.success('PDF rendered — view or download it below.');
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : 'Preview failed!');
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async () => {
    setBusy(true);
    try {
      await downloadLetterPdf(letter.id, pdfFilename);
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : 'Download failed!');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitToCeo = async () => {
    setBusy(true);
    try {
      await submitLetterToCeo(letter.id);
      toast.success('Submitted to CEO!');
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : 'Submit failed!');
    } finally {
      setBusy(false);
    }
  };

  const handleSendToEmployee = (message: string | undefined) =>
    sendLetterToEmployee(letter.id, message);

  const pdfFilename = `${letter.type.toLowerCase()}-letter-${letter.id}.pdf`;
  const subjectLabel = letter.isCandidate ? `${letter.subjectName} (candidate)` : letter.subjectName;

  return (
    <DashboardContent>
      <CustomBreadcrumbs
        heading={letter.templateName}
        links={[
          { name: 'Dashboard', href: paths.dashboard.root },
          { name: 'Letters', href: paths.dashboard.letters.root },
          { name: subjectLabel },
        ]}
        sx={{ mb: { xs: 3, md: 5 } }}
      />

      <Grid container spacing={3}>
        <Grid size={{ xs: 12, md: 8 }}>
          <Stack spacing={3}>
            <Card sx={{ p: { xs: 2, md: 3 } }}>
              <Stack
                direction="row"
                justifyContent="space-between"
                alignItems="flex-start"
                sx={{ mb: 3, gap: 1.5, flexWrap: 'wrap' }}
              >
                <Stack spacing={0.5} sx={{ minWidth: 0 }}>
                  <Typography variant="h6">{letter.templateName}</Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {letter.type} · for {subjectLabel} · prepared by {letter.preparedByName}
                  </Typography>
                </Stack>
                <LetterStatusLabel status={letter.status} />
              </Stack>

              {isLocked && (
                <Alert severity="info" icon={<Iconify icon="solar:lock-password-outline" />} sx={{ mb: 3 }}>
                  The CEO has signed this letter, so it can no longer be changed. To change it,
                  create a new letter.
                </Alert>
              )}

              {canEdit && letter.hasCustomBody && (
                <Alert severity="info" sx={{ mb: 3 }}>
                  This letter&apos;s wording was edited, so names and details are changed in the
                  letter text. Use <strong>Edit letter text</strong>, or reset it to the template
                  wording to use these fields again.
                </Alert>
              )}

              <LetterManualFields
                fields={fieldsSchema}
                values={values}
                onChange={handleFieldChange}
                disabled={!canEditFields}
              />

              <TextField
                fullWidth
                multiline
                minRows={2}
                label="Notes (optional)"
                placeholder="Printed in the letter, above the sign-off"
                helperText="Everyone who sees this letter, including the employee, will see this note."
                value={notesValue}
                onChange={(event) => setEditNotes(event.target.value.slice(0, 2000))}
                disabled={!canEdit}
                sx={{ mt: 3 }}
              />

              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                alignItems={{ xs: 'stretch', sm: 'center' }}
                sx={{ mt: 3, flexWrap: 'wrap', gap: 1.5 }}
              >
                {canEdit && hasEdits && (
                  <Button variant="contained" loading={saving} onClick={handleSaveFields}>
                    Save changes
                  </Button>
                )}

                {canEditText && (
                  <Button
                    variant="outlined"
                    color={letter.status === 'CHANGES_REQUESTED' ? 'warning' : 'inherit'}
                    startIcon={<Iconify icon="solar:pen-bold" />}
                    onClick={editTextDialog.onTrue}
                    disabled={busy || hasEdits}
                  >
                    Edit letter text
                  </Button>
                )}

                {canPreview && (
                  <Button
                    variant="outlined"
                    startIcon={<Iconify icon="solar:file-text-bold" />}
                    onClick={handlePreview}
                    disabled={busy}
                  >
                    Render / re-render preview
                  </Button>
                )}

                {canDownload && (
                  <>
                    <Button
                      variant="contained"
                      color="inherit"
                      startIcon={<Iconify icon="solar:eye-bold" />}
                      onClick={pdfViewer.onTrue}
                      disabled={busy}
                    >
                      View PDF
                    </Button>
                    <Button
                      variant="outlined"
                      startIcon={<Iconify icon="solar:download-bold" />}
                      onClick={handleDownload}
                      disabled={busy}
                    >
                      Download PDF
                    </Button>
                  </>
                )}

                {canSubmitToCeo && (
                  <Button variant="contained" onClick={handleSubmitToCeo} disabled={busy}>
                    Submit to CEO
                  </Button>
                )}

                {canCeoAct && (
                  <>
                    <Button
                      variant="outlined"
                      color="warning"
                      onClick={requestChangesDialog.onTrue}
                    >
                      Request changes
                    </Button>
                    <Button variant="contained" onClick={signDialog.onTrue}>
                      Sign as CEO
                    </Button>
                  </>
                )}

                {canSendToEmployee && (
                  <Button variant="contained" onClick={sendToEmployeeDialog.onTrue} disabled={busy}>
                    {letter.isCandidate ? 'Send to candidate by email' : 'Send to employee'}
                  </Button>
                )}

                {canEmployeeSign && (
                  <Button variant="contained" onClick={signDialog.onTrue}>
                    Sign now
                  </Button>
                )}

                {waitingMessage && (
                  <Typography variant="body2" sx={{ color: 'text.secondary', fontStyle: 'italic' }}>
                    {waitingMessage}
                  </Typography>
                )}
              </Stack>
            </Card>

            <Card>
              <CardHeader title="Signatures" />
              <Stack sx={{ px: { xs: 2, md: 3 }, pb: { xs: 2, md: 3 }, pt: 2 }} spacing={1.5}>
                {!letter.signatures?.length && (
                  <Typography variant="body2" sx={{ color: 'text.disabled' }}>
                    No signatures yet.
                  </Typography>
                )}
                {letter.signatures?.map((sig) => (
                  <Stack
                    key={sig.id}
                    direction="row"
                    justifyContent="space-between"
                    sx={{ flexWrap: 'wrap', columnGap: 2, rowGap: 0.5 }}
                  >
                    <Typography variant="body2">
                      <strong>{sig.signerName}</strong> ({sig.signerRole})
                    </Typography>
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                      {new Date(sig.signedAt).toLocaleString()}
                    </Typography>
                  </Stack>
                ))}
              </Stack>
            </Card>
          </Stack>
        </Grid>

        <Grid size={{ xs: 12, md: 4 }}>
          <LetterTimeline events={letter.events ?? []} />
        </Grid>
      </Grid>

      {canCeoAct && (
        <>
          <LetterSignDialog
            open={signDialog.value}
            onClose={signDialog.onFalse}
            title="Sign as CEO"
            description="This countersigns the letter and moves it to CEO signed."
            onConfirm={(signatureText) => ceoSignLetter(letter.id, signatureText)}
          />
          <LetterRequestChangesDialog
            open={requestChangesDialog.value}
            onClose={requestChangesDialog.onFalse}
            onConfirm={(comment) => requestLetterChanges(letter.id, comment)}
          />
        </>
      )}

      {canEmployeeSign && (
        <LetterSignDialog
          open={signDialog.value}
          onClose={signDialog.onFalse}
          title="Sign your letter"
          description="Typing your name below confirms you've read and accept this letter."
          onConfirm={(signatureText) =>
            employeeSignLetter(letter.id, signatureText, letter.subjectUserId ?? undefined)
          }
        />
      )}

      {canSendToEmployee && (
        <LetterSendToEmployeeDialog
          open={sendToEmployeeDialog.value}
          onClose={sendToEmployeeDialog.onFalse}
          onConfirm={handleSendToEmployee}
          isCandidate={letter.isCandidate}
        />
      )}

      {canEditText && (
        <LetterEditTextDialog
          open={editTextDialog.value}
          onClose={editTextDialog.onFalse}
          initialHtml={letter.bodyHtml ?? ''}
          hasCustomBody={!!letter.hasCustomBody}
          ceoComment={latestCeoComment}
          onSave={handleSaveText}
        />
      )}

      {canDownload && (
        <PdfViewerDialog
          open={pdfViewer.value}
          onClose={pdfViewer.onFalse}
          title={`${letter.templateName} — ${letter.subjectName}`}
          filename={pdfFilename}
          load={() => fetchLetterPdfBlob(letter.id)}
        />
      )}
    </DashboardContent>
  );
}
