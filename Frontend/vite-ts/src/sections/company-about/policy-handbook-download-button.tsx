import type { ButtonProps } from '@mui/material/Button';

import { useState } from 'react';

import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';

import { useGetMyPolicyAcknowledgement } from 'src/actions/about';

import { toast } from 'src/components/snackbar';
import { Iconify } from 'src/components/iconify';

// ----------------------------------------------------------------------

/**
 * "Download PDF" for the Employee Policy Handbook. The PDF code (and @react-pdf) is only loaded
 * when someone clicks, so it doesn't slow down the handbook page.
 */
export function PolicyHandbookDownloadButton({ children, ...other }: ButtonProps) {
  const { ack } = useGetMyPolicyAcknowledgement();
  const [busy, setBusy] = useState(false);

  const handleDownload = async () => {
    setBusy(true);
    try {
      const { downloadPolicyHandbookPdf } = await import('./policy-handbook-pdf');
      await downloadPolicyHandbookPdf({
        version: ack?.version,
        signedBy: ack?.acknowledged ? ack.signatureText : null,
        signedAt: ack?.acknowledged ? ack.acknowledgedAt : null,
      });
    } catch (error) {
      console.error(error);
      toast.error('Could not create the PDF. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="outlined"
      onClick={handleDownload}
      disabled={busy}
      startIcon={
        busy ? (
          <CircularProgress size={18} color="inherit" />
        ) : (
          <Iconify icon="eva:cloud-download-fill" />
        )
      }
      {...other}
    >
      {children ?? (busy ? 'Preparing PDF…' : 'Download PDF')}
    </Button>
  );
}
