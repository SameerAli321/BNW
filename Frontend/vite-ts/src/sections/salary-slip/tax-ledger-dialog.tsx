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
  taxYearOf,
  taxYearLabel,
  currentSalaryMonth,
  exportTaxLedgerAnnual,
  exportTaxLedgerMonthly,
  exportTaxLedgerEmployee,
} from 'src/actions/salary-slips';

import { toast } from 'src/components/snackbar';

// ----------------------------------------------------------------------

type Kind = 'MONTHLY' | 'ANNUAL' | 'EMPLOYEE';

const KINDS: { value: Kind; label: string; help: string }[] = [
  {
    value: 'MONTHLY',
    label: 'One month — every employee',
    help: 'Gross, taxable salary and tax deducted for each employee in the month, with totals.',
  },
  {
    value: 'ANNUAL',
    label: 'Tax year — every employee',
    help: 'A monthly summary, each employee’s tax month by month with annual totals, and a sheet for every month.',
  },
  {
    value: 'EMPLOYEE',
    label: 'Tax year — one employee',
    help: 'One employee’s figures for each month of the tax year, with running taxable salary and tax.',
  },
];

type Props = {
  month: string;
  /** Employees on the open month's sheet, to pick from for the per-employee ledger. */
  employees: PayrollRow[];
  onClose: () => void;
};

/** Excel tax ledgers built from the saved payroll rows. Tax years run July–June. */
export function TaxLedgerDialog({ month: sheetMonth, employees, onClose }: Props) {
  const [kind, setKind] = useState<Kind>('MONTHLY');
  const [month, setMonth] = useState(sheetMonth);
  const [taxYear, setTaxYear] = useState(taxYearOf(sheetMonth));
  const [employee, setEmployee] = useState<PayrollRow | null>(null);
  const [downloading, setDownloading] = useState(false);

  const latestTaxYear = taxYearOf(currentSalaryMonth());
  const years = Array.from({ length: 6 }, (_, i) => latestTaxYear - i);
  const monthValid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const ready = kind === 'MONTHLY' ? monthValid : kind === 'EMPLOYEE' ? !!employee : true;

  const onDownload = async () => {
    if (!ready) return;
    setDownloading(true);
    try {
      if (kind === 'MONTHLY') await exportTaxLedgerMonthly(month);
      else if (kind === 'ANNUAL') await exportTaxLedgerAnnual(taxYear);
      else await exportTaxLedgerEmployee(employee!.employeeId, employee!.employeeName, taxYear);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not export the tax ledger');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Export tax ledger</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          <TextField
            select
            label="Report"
            value={kind}
            onChange={(event) => setKind(event.target.value as Kind)}
            helperText={KINDS.find((k) => k.value === kind)!.help}
          >
            {KINDS.map((k) => (
              <MenuItem key={k.value} value={k.value}>
                {k.label}
              </MenuItem>
            ))}
          </TextField>

          {kind === 'MONTHLY' ? (
            <TextField
              type="month"
              label="Month"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
              error={!monthValid}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: currentSalaryMonth() } }}
            />
          ) : (
            <TextField
              select
              label="Tax year"
              value={taxYear}
              onChange={(event) => setTaxYear(Number(event.target.value))}
            >
              {years.map((y) => (
                <MenuItem key={y} value={y}>
                  {taxYearLabel(y)}
                </MenuItem>
              ))}
            </TextField>
          )}

          {kind === 'EMPLOYEE' && (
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
            Only saved payroll rows are included — a month nobody has filled in yet shows no tax.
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
