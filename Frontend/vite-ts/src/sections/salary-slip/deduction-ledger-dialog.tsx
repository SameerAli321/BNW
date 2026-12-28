import type { PayrollRow } from 'src/actions/salary-slips';

import { useState } from 'react';

import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import DialogTitle from '@mui/material/DialogTitle';
import Autocomplete from '@mui/material/Autocomplete';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';

import {
  shiftMonth,
  MAX_LEDGER_MONTHS,
  currentSalaryMonth,
  exportDeductionLedger,
} from 'src/actions/salary-slips';

import { toast } from 'src/components/snackbar';

// ----------------------------------------------------------------------

type Scope = 'ALL' | 'EMPLOYEE';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Number of months from `from` to `to`, inclusive. */
const monthCount = (from: string, to: string) => {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
};

type Props = {
  month: string;
  /** Employees on the open month's sheet, to pick from for one employee's ledger. */
  employees: PayrollRow[];
  onClose: () => void;
};

/**
 * Excel security deduction ledger over a range of months (default: the 6 months ending with the open
 * month): security deducted per employee per month, with totals and how many months it was deducted.
 */
export function DeductionLedgerDialog({ month: sheetMonth, employees, onClose }: Props) {
  const [scope, setScope] = useState<Scope>('ALL');
  const [from, setFrom] = useState(shiftMonth(sheetMonth, -5));
  const [to, setTo] = useState(sheetMonth);
  const [employee, setEmployee] = useState<PayrollRow | null>(null);
  const [downloading, setDownloading] = useState(false);

  const valid = MONTH.test(from) && MONTH.test(to);
  const count = valid ? monthCount(from, to) : 0;
  const rangeError = !valid
    ? 'Pick both months'
    : count < 1
      ? 'The start month must be on or before the end month'
      : count > MAX_LEDGER_MONTHS
        ? `At most ${MAX_LEDGER_MONTHS} months`
        : '';
  const ready = !rangeError && (scope === 'ALL' || !!employee);

  const onDownload = async () => {
    if (!ready) return;
    setDownloading(true);
    try {
      await exportDeductionLedger(
        from,
        to,
        scope === 'EMPLOYEE'
          ? { id: employee!.employeeId, name: employee!.employeeName }
          : undefined
      );
      onClose();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not export the security deduction ledger'
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Export security deduction ledger</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          <TextField
            select
            label="Report"
            value={scope}
            onChange={(event) => setScope(event.target.value as Scope)}
            helperText={
              scope === 'ALL'
                ? 'Each employee’s previous security (held before the start month), security deducted each month, anything paid back, and the balance still to pay back — with monthly totals.'
                : 'One employee’s previous security, then each month’s deduction with the running amount held, any pay back, and the balance to pay back.'
            }
          >
            <MenuItem value="ALL">Every employee</MenuItem>
            <MenuItem value="EMPLOYEE">One employee</MenuItem>
          </TextField>

          <Stack direction="row" spacing={2}>
            <TextField
              fullWidth
              type="month"
              label="From"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              error={!!rangeError}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: currentSalaryMonth() } }}
            />
            <TextField
              fullWidth
              type="month"
              label="To"
              value={to}
              onChange={(event) => setTo(event.target.value)}
              error={!!rangeError}
              helperText={rangeError || `${count} month${count === 1 ? '' : 's'}`}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: currentSalaryMonth() } }}
            />
          </Stack>

          {scope === 'EMPLOYEE' && (
            <Autocomplete
              options={employees}
              value={employee}
              onChange={(_event, value) => setEmployee(value)}
              getOptionLabel={(r) => `${r.employeeName}${r.staffId ? ` (${r.staffId})` : ''}`}
              isOptionEqualToValue={(a, b) => a.employeeId === b.employeeId}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="Employee"
                  helperText="Employees on the open month's sheet. For someone who has left, open a month they were on first."
                />
              )}
            />
          )}

          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Only saved payroll rows are included — a month nobody has filled in yet shows no
            security deduction.
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="contained" loading={downloading} disabled={!ready} onClick={onDownload}>
          Download Excel
        </Button>
      </DialogActions>
    </Dialog>
  );
}
