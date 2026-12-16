import { useState } from 'react';

import Alert from '@mui/material/Alert';
import Stack from '@mui/material/Stack';
import Dialog from '@mui/material/Dialog';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import DialogTitle from '@mui/material/DialogTitle';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';

import { Editor } from 'src/components/editor';
import { toast } from 'src/components/snackbar';
import { Iconify } from 'src/components/iconify';

// ----------------------------------------------------------------------

type Props = {
  open: boolean;
  onClose: () => void;
  /** The letter's current wording, names already filled in (LetterDto.bodyHtml). */
  initialHtml: string;
  /** True when this letter already has its own wording (it can be reset to the template's). */
  hasCustomBody: boolean;
  /** The CEO's latest "Request changes" comment, shown while editing. */
  ceoComment?: string | null;
  /** Saves the wording; null goes back to the template's. */
  onSave: (bodyHtml: string | null) => Promise<void>;
};

/**
 * "Edit letter text" — HR rewrites this one letter's wording before the CEO signs it (e.g. after
 * the CEO asked for changes). Only this letter changes; the template stays as it is.
 * The dialog's content mounts fresh each time it opens, so the editor always starts from the saved text.
 */
export function LetterEditTextDialog({
  open,
  onClose,
  initialHtml,
  hasCustomBody,
  ceoComment,
  onSave,
}: Props) {
  const [html, setHtml] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleClose = () => {
    setHtml(null);
    onClose();
  };

  const save = async (value: string | null, message: string) => {
    setSaving(true);
    try {
      await onSave(value);
      toast.success(message);
      handleClose();
    } catch (error) {
      console.error(error);
      toast.error(error instanceof Error ? error.message : 'Save failed!');
    } finally {
      setSaving(false);
    }
  };

  const isEmpty = html !== null && !html.replace(/<[^>]+>/g, '').trim();

  return (
    <Dialog open={open} onClose={saving ? undefined : handleClose} fullWidth maxWidth="md">
      <DialogTitle>Edit letter text</DialogTitle>

      <DialogContent>
        <Stack spacing={2}>
          {ceoComment && (
            <Alert severity="warning" icon={<Iconify icon="solar:chat-round-dots-bold" />}>
              <Typography variant="subtitle2">The CEO asked for these changes</Typography>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-line' }}>
                {ceoComment}
              </Typography>
            </Alert>
          )}

          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Change any wording, names or details below. This changes only this letter, not the
            template. <strong>{'{{date}}'}</strong> becomes the date the CEO signs; leave it as it
            is.
          </Typography>

          <Editor
            value={initialHtml}
            onChange={setHtml}
            placeholder="Letter text"
            editorProps={{ attributes: { spellcheck: 'true' } }}
            sx={{ maxHeight: 560 }}
          />
        </Stack>
      </DialogContent>

      <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
        {hasCustomBody && (
          <Button
            color="inherit"
            disabled={saving}
            onClick={() => save(null, 'Wording reset to the template.')}
            startIcon={<Iconify icon="solar:restart-bold" />}
            sx={{ mr: 'auto' }}
          >
            Reset to template wording
          </Button>
        )}
        <Button color="inherit" variant="outlined" onClick={handleClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          variant="contained"
          loading={saving}
          disabled={html === null || isEmpty}
          onClick={() => html && save(html, 'Letter text saved.')}
        >
          Save text
        </Button>
      </DialogActions>
    </Dialog>
  );
}
