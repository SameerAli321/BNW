import type { UserDto } from 'src/types/user';
import type { EmployeeSecurityDto } from 'src/actions/salary-slips';

import { useState } from 'react';

import Box from '@mui/material/Box';
import Alert from '@mui/material/Alert';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import Switch from '@mui/material/Switch';
import TableRow from '@mui/material/TableRow';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import DialogTitle from '@mui/material/DialogTitle';
import Autocomplete from '@mui/material/Autocomplete';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import InputAdornment from '@mui/material/InputAdornment';
import FormControlLabel from '@mui/material/FormControlLabel';

import { useGetUsers } from 'src/actions/users';
import {
  fSalary,
  fSalaryMonth,
  payBackSecurity,
  currentSalaryMonth,
  setPreviousSecurity,
  undoSecurityPayBack,
  useGetSecurityDeposits,
} from 'src/actions/salary-slips';

import { Label } from 'src/components/label';
import { toast } from 'src/components/snackbar';
import { Iconify } from 'src/components/iconify';
import { Scrollbar } from 'src/components/scrollbar';
import { ConfirmDialog } from 'src/components/custom-dialog';
import { TableNoData, TableSkeleton, TableHeadCustom } from 'src/components/table';

// ----------------------------------------------------------------------

const HEAD = [
  { id: 'employee', label: 'Employee' },
  { id: 'previous', label: 'Previous security', align: 'right' as const },
  { id: 'payroll', label: 'Deducted through payroll', align: 'right' as const },
  { id: 'held', label: 'Total held', align: 'right' as const },
  { id: 'paidBack', label: 'Paid back', align: 'right' as const },
  { id: 'balance', label: 'Balance to pay back', align: 'right' as const },
  { id: 'status', label: 'Status' },
  { id: 'actions', label: '', align: 'right' as const },
];

const AMOUNT = /^\d+(\.\d{1,2})?$/;

/**
 * Security held back from salary, kept like a loan in reverse: it builds up month by month from
 * the payroll sheet's Security deduction, plus any "previous security" deducted before the system,
 * and is paid back when the employee leaves. HR / Admin edit; the accountant can see it.
 */
export function SecurityPanel({ canManage }: { canManage: boolean }) {
  const [includePaidBack, setIncludePaidBack] = useState(false);
  const [editing, setEditing] = useState<EmployeeSecurityDto | 'NEW' | null>(null);
  const [payingBack, setPayingBack] = useState<EmployeeSecurityDto | null>(null);
  const [undoing, setUndoing] = useState<EmployeeSecurityDto | null>(null);
  const [busy, setBusy] = useState(false);
  const { deposits, depositsLoading, depositsError } = useGetSecurityDeposits({ includePaidBack });

  const owed = deposits.reduce((sum, d) => sum + Math.round(d.balance * 100), 0) / 100;

  const onUndo = async () => {
    if (!undoing) return;
    setBusy(true);
    try {
      await undoSecurityPayBack(undoing.employeeId);
      toast.success(`Pay back for ${undoing.employeeName} undone`);
      setUndoing(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not undo the pay back');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Box
        sx={{
          p: 2.5,
          gap: 2,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Stack direction="row" spacing={3} alignItems="center">
          <FormControlLabel
            control={
              <Switch
                checked={includePaidBack}
                onChange={(event) => setIncludePaidBack(event.target.checked)}
              />
            }
            label="Show paid back"
          />
          <Typography variant="subtitle2">Still to pay back: {fSalary(owed)}</Typography>
        </Stack>
        {canManage && (
          <Button
            variant="contained"
            startIcon={<Iconify icon="mingcute:add-line" />}
            onClick={() => setEditing('NEW')}
          >
            Add previous security
          </Button>
        )}
      </Box>

      {depositsError && (
        <Alert severity="error" sx={{ mx: 2.5, mb: 2 }}>
          {depositsError.message}
        </Alert>
      )}

      <Scrollbar>
        <Table sx={{ minWidth: 1000 }}>
          <TableHeadCustom headCells={HEAD} rowCount={deposits.length} />
          <TableBody>
            {depositsLoading ? (
              <TableSkeleton rowCount={3} cellCount={HEAD.length} sx={{ height: 69 }} />
            ) : (
              deposits.map((d) => {
                const left = d.employeeStatus === 'INACTIVE';
                return (
                  <TableRow key={d.employeeId} hover>
                    <TableCell>
                      <Typography variant="subtitle2">{d.employeeName}</Typography>
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        {[
                          d.employeeCode,
                          d.firstMonth &&
                            `${d.monthsDeducted} ${d.monthsDeducted === 1 ? 'month' : 'months'} from ${fSalaryMonth(d.firstMonth)}`,
                          d.notes,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Typography>
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {fSalary(d.previousAmount)}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {fSalary(d.deductedThroughPayroll)}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {fSalary(d.totalHeld)}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {d.paidBack ? fSalary(d.paidBack) : '—'}
                      {d.paidBackMonthLabel && (
                        <Typography
                          variant="caption"
                          component="div"
                          sx={{ color: 'text.secondary' }}
                        >
                          {d.paidBackMonthLabel}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontWeight: 700 }}>
                      {fSalary(d.balance)}
                    </TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={0.5}>
                        {d.status === 'PAID_BACK' ? (
                          <Label variant="soft" color="success">
                            Paid back
                          </Label>
                        ) : (
                          <Label variant="soft" color="info">
                            Holding
                          </Label>
                        )}
                        {left && d.balance > 0 && (
                          <Label variant="soft" color="warning">
                            Left — due
                          </Label>
                        )}
                      </Stack>
                    </TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {canManage && (
                        <>
                          <Button size="small" color="inherit" onClick={() => setEditing(d)}>
                            Previous
                          </Button>
                          {d.balance > 0 && (
                            <Button size="small" onClick={() => setPayingBack(d)}>
                              Pay back
                            </Button>
                          )}
                          {d.paidBack > 0 && (
                            <Button size="small" color="error" onClick={() => setUndoing(d)}>
                              Undo
                            </Button>
                          )}
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
            <TableNoData notFound={!depositsLoading && !deposits.length} />
          </TableBody>
        </Table>
      </Scrollbar>

      <Box sx={{ px: 2.5, py: 2 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Total held = previous security (deducted before the system) + security deducted on saved
          payroll rows. Pay it back when the employee leaves.
        </Typography>
      </Box>

      {editing && (
        <PreviousSecurityDialog
          deposit={editing === 'NEW' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {payingBack && <PayBackDialog deposit={payingBack} onClose={() => setPayingBack(null)} />}

      <ConfirmDialog
        open={!!undoing}
        onClose={() => setUndoing(null)}
        title="Undo this pay back?"
        content={
          undoing
            ? `${fSalary(undoing.paidBack)} will show as still held for ${undoing.employeeName}.`
            : ''
        }
        action={
          <Button variant="contained" color="error" loading={busy} onClick={onUndo}>
            Undo pay back
          </Button>
        }
      />
    </>
  );
}

// ----------------------------------------------------------------------

function PreviousSecurityDialog({
  deposit,
  onClose,
}: {
  deposit: EmployeeSecurityDto | null;
  onClose: () => void;
}) {
  const [employee, setEmployee] = useState<UserDto | null>(null);
  const [search, setSearch] = useState('');
  const [amount, setAmount] = useState(deposit ? String(deposit.previousAmount) : '');
  const [notes, setNotes] = useState(deposit?.notes ?? '');
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const { users, usersLoading } = useGetUsers({ q: search.trim() || undefined, limit: 50 });

  const employeeId = deposit?.employeeId ?? employee?.id;
  const errors = {
    employee: employeeId ? null : 'Choose an employee',
    amount: AMOUNT.test(amount.trim()) ? null : 'Enter the amount (0 or more)',
  };
  const valid = !errors.employee && !errors.amount;
  const show = (message: string | null) => (submitted ? message || undefined : undefined);

  const onSubmit = async () => {
    setSubmitted(true);
    if (!valid || !employeeId) return;
    setSaving(true);
    try {
      await setPreviousSecurity(employeeId, {
        previousAmount: Number(amount),
        notes: notes.trim(),
      });
      toast.success('Previous security saved');
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the previous security');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Previous security{deposit ? ` — ${deposit.employeeName}` : ''}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          {!deposit && (
            <Autocomplete
              options={users}
              value={employee}
              loading={usersLoading}
              filterOptions={(options) => options}
              onInputChange={(_event, value, reason) => reason === 'input' && setSearch(value)}
              onChange={(_event, value) => setEmployee(value)}
              getOptionLabel={(u) =>
                `${u.firstName} ${u.lastName}${u.employeeCode ? ` (${u.employeeCode})` : ''}`
              }
              isOptionEqualToValue={(a, b) => a.id === b.id}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="Employee"
                  required
                  error={!!show(errors.employee)}
                  helperText={show(errors.employee)}
                />
              )}
            />
          )}
          <TextField
            required
            label="Security deducted before the system"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            error={!!show(errors.amount)}
            helperText={
              show(errors.amount) ??
              'The total security already held back from earlier salaries, before payroll was run here.'
            }
            slotProps={{
              input: { startAdornment: <InputAdornment position="start">Rs</InputAdornment> },
              htmlInput: { inputMode: 'decimal' },
            }}
          />
          <TextField
            label="Notes"
            multiline
            minRows={2}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="e.g. 10% from Jan 2025 to Sep 2026"
            slotProps={{ htmlInput: { maxLength: 500 } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="contained" loading={saving} onClick={onSubmit}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ----------------------------------------------------------------------

function PayBackDialog({
  deposit,
  onClose,
}: {
  deposit: EmployeeSecurityDto;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(String(deposit.balance));
  const [month, setMonth] = useState(currentSalaryMonth());
  const [saving, setSaving] = useState(false);

  const value = Number(amount);
  const amountError = !AMOUNT.test(amount.trim())
    ? 'Enter the amount'
    : !(value > 0)
      ? 'More than zero'
      : Math.round(value * 100) > Math.round(deposit.balance * 100)
        ? `At most ${fSalary(deposit.balance)}`
        : null;
  const monthError = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? null : 'Choose a month';

  const onSubmit = async () => {
    if (amountError || monthError) return;
    setSaving(true);
    try {
      await payBackSecurity(deposit.employeeId, { month, amount: value });
      toast.success(`${fSalary(value)} security paid back to ${deposit.employeeName}`);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not record the pay back');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Pay back security — {deposit.employeeName}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Held: {fSalary(deposit.totalHeld)} (previous {fSalary(deposit.previousAmount)} + payroll{' '}
            {fSalary(deposit.deductedThroughPayroll)})
            {deposit.paidBack ? `, already paid back ${fSalary(deposit.paidBack)}` : ''}.
          </Typography>
          <TextField
            label="Amount paid back"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            error={!!amountError}
            helperText={amountError ?? 'Defaults to everything still held.'}
            slotProps={{
              input: { startAdornment: <InputAdornment position="start">Rs</InputAdornment> },
              htmlInput: { inputMode: 'decimal' },
            }}
          />
          <TextField
            type="month"
            label="Paid back in"
            value={month}
            onChange={(event) => setMonth(event.target.value)}
            error={!!monthError}
            helperText={monthError}
            slotProps={{ inputLabel: { shrink: true } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          loading={saving}
          disabled={!!amountError || !!monthError}
          onClick={onSubmit}
        >
          Record pay back
        </Button>
      </DialogActions>
    </Dialog>
  );
}
