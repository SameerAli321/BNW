import type { AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios';

import axios from 'axios';

import { CONFIG } from 'src/global-config';

// ----------------------------------------------------------------------

// BNW OMS API — see docs/API_CONTRACT_SPRINT1.md (binding contract, keep in sync).
// Base path already includes /api/v1 (see VITE_SERVER_URL), so endpoint paths below are relative to that.
export const endpoints = {
  auth: {
    me: '/auth/me',
    signIn: '/auth/login',
    // Self-registration is out of scope for Sprint 1 (HR/Admin creates users via POST /users,
    // see endpoints.users.list). Route kept only so the template's existing demo sign-up page
    // still compiles; it is not linked from the BNW OMS nav and is not part of the API contract.
    signUp: '/auth/register',
    refresh: '/auth/refresh',
    logout: '/auth/logout',
    changePassword: '/auth/change-password',
  },
  users: {
    list: '/users',
    details: (id: number | string) => `/users/${id}`,
    // Team Hierarchy page — active users' basic info, any signed-in user.
    hierarchy: '/users/hierarchy',
    reports: (id: number | string) => `/users/${id}/reports`,
    // Gap-fix — see docs/API_CONTRACT_GAPS_FIX.md Gap 1.
    profile: (id: number | string) => `/users/${id}/profile`,
    resetPassword: (id: number | string) => `/users/${id}/reset-password`,
    // Own profile picture — POST (multipart 'file') to upload / replace, DELETE to remove.
    myAvatar: '/users/me/avatar',
    myAbout: '/users/me/about',
    // HR / ADMIN — someone else's profile picture.
    avatar: (id: number | string) => `/users/${id}/avatar`,
    // PATCH { notifyAllRequests } — HR / ADMIN / CEO opt in to a notification for every new request.
    notificationPreferences: '/users/me/notification-preferences',
  },
  roles: '/roles',
  departments: '/departments',
  // Gap-fix — see docs/API_CONTRACT_GAPS_FIX.md Gap 2. CEO/ADMIN only.
  auditLogs: '/audit-logs',
  // "Notes for HR" written on create forms — POST anyone, GET / DELETE HR / ADMIN.
  internalNotes: '/internal-notes',
  // Sprint 2 — E-record & Staff summary, see docs/API_CONTRACT_SPRINT2.md.
  staffSummary: {
    list: '/staff-summary',
    export: '/staff-summary/export',
  },
  employees: {
    record: (id: number | string) => `/employees/${id}/record`,
    documents: (id: number | string) => `/employees/${id}/documents`,
    documentRequests: (id: number | string) => `/employees/${id}/document-requests`,
  },
  documents: {
    download: (id: number | string) => `/documents/${id}/download`,
    details: (id: number | string) => `/documents/${id}`,
  },
  documentTypes: '/document-types',
  // Sprint 3 — Letter engine, see docs/API_CONTRACT_SPRINT3.md.
  letterTemplates: {
    list: '/letter-templates',
    details: (id: number | string) => `/letter-templates/${id}`,
    fields: (id: number | string) => `/letter-templates/${id}/fields`,
  },
  letters: {
    list: '/letters',
    details: (id: number | string) => `/letters/${id}`,
    preview: (id: number | string) => `/letters/${id}/preview`,
    submitToCeo: (id: number | string) => `/letters/${id}/submit-to-ceo`,
    requestChanges: (id: number | string) => `/letters/${id}/request-changes`,
    ceoSign: (id: number | string) => `/letters/${id}/ceo-sign`,
    sendToEmployee: (id: number | string) => `/letters/${id}/send-to-employee`,
    employeeSign: (id: number | string) => `/letters/${id}/employee-sign`,
    pdf: (id: number | string) => `/letters/${id}/pdf`,
  },
  // Sprint 4 — Appraisals (employee-initiated quarterly flow), see
  // docs/API_CONTRACT_SPRINT4.md.
  appraisalRequests: {
    list: '/appraisal-requests',
    mine: '/appraisal-requests/mine',
    formDefaults: '/appraisal-requests/form-defaults',
    team: '/appraisal-requests/team',
    pendingCeo: '/appraisal-requests/pending-ceo',
    details: (id: number | string) => `/appraisal-requests/${id}`,
    managerDecision: (id: number | string) => `/appraisal-requests/${id}/manager-decision`,
    ceoDecision: (id: number | string) => `/appraisal-requests/${id}/ceo-decision`,
  },
  // Sprint 5 — Hiring (candidates, bulk CV upload, convert-to-employee, joining pack), see
  // docs/API_CONTRACT_SPRINT5.md.
  candidates: {
    list: '/candidates',
    bulkUpload: '/candidates/bulk-upload',
    details: (id: number | string) => `/candidates/${id}`,
    cv: (id: number | string) => `/candidates/${id}/cv`,
    convert: (id: number | string) => `/candidates/${id}/convert`,
  },
  // Interview scheduling — HR / ADMIN; the candidate + interviewers are emailed an invitation.
  interviews: {
    list: '/interviews',
    forCandidate: (candidateId: number | string) => `/candidates/${candidateId}/interviews`,
    preview: (candidateId: number | string) => `/candidates/${candidateId}/interviews/preview`,
    details: (id: number | string) => `/interviews/${id}`,
    cancel: (id: number | string) => `/interviews/${id}/cancel`,
    resend: (id: number | string) => `/interviews/${id}/resend`,
    outcome: (id: number | string) => `/interviews/${id}/outcome`,
  },
  // Outgoing email (SMTP) — status for HR / ADMIN, test send for ADMIN.
  smtp: {
    status: '/mail/status',
    test: '/mail/test',
  },
  joiningPackItems: {
    list: '/joining-pack-items',
    details: (id: number | string) => `/joining-pack-items/${id}`,
    acknowledge: (id: number | string) => `/joining-pack-items/${id}/acknowledge`,
  },
  // Daily activity log (guide §3.1 U3), see docs/API_CONTRACT_ACTIVITY_LOG.md.
  activityLogs: {
    list: '/activity-logs',
    mine: '/activity-logs/mine',
    team: '/activity-logs/team',
    details: (id: number | string) => `/activity-logs/${id}`,
  },
  // Complaint form — anyone submits, HR/ADMIN respond.
  complaints: {
    list: '/complaints',
    mine: '/complaints/mine',
    details: (id: number | string) => `/complaints/${id}`,
    hrResponse: (id: number | string) => `/complaints/${id}/hr-response`,
    pdf: (id: number | string) => `/complaints/${id}/pdf`,
  },
  // Attendance regularization form — employee submits, HOD recommends, HR records.
  attendanceRegularizations: {
    list: '/attendance-regularizations',
    mine: '/attendance-regularizations/mine',
    team: '/attendance-regularizations/team',
    details: (id: number | string) => `/attendance-regularizations/${id}`,
    hodRecommendation: (id: number | string) =>
      `/attendance-regularizations/${id}/hod-recommendation`,
    hrDecision: (id: number | string) => `/attendance-regularizations/${id}/hr-decision`,
    pdf: (id: number | string) => `/attendance-regularizations/${id}/pdf`,
  },
  // Leave / holiday — employee applies, manager approves, HR gives final approval.
  leaveTypes: {
    list: '/leave-types',
    details: (id: number | string) => `/leave-types/${id}`,
  },
  leaveRequests: {
    list: '/leave-requests',
    mine: '/leave-requests/mine',
    team: '/leave-requests/team',
    balance: (userId: number | string) => `/leave-requests/balance/${userId}`,
    details: (id: number | string) => `/leave-requests/${id}`,
    managerDecision: (id: number | string) => `/leave-requests/${id}/manager-decision`,
    hrDecision: (id: number | string) => `/leave-requests/${id}/hr-decision`,
    cancel: (id: number | string) => `/leave-requests/${id}/cancel`,
    // Approved leave: the employee asks, HR / ADMIN decide.
    requestCancellation: (id: number | string) => `/leave-requests/${id}/request-cancellation`,
    cancellationDecision: (id: number | string) => `/leave-requests/${id}/cancellation-decision`,
    pdf: (id: number | string) => `/leave-requests/${id}/pdf`,
  },
  // Work orders — reimbursement claims + equipment requests (manager → CEO over limit → Payroll / HR).
  workOrders: {
    list: '/work-orders',
    mine: '/work-orders/mine',
    team: '/work-orders/team',
    queue: '/work-orders/queue',
    settings: '/work-orders/settings',
    details: (id: number | string) => `/work-orders/${id}`,
    pdf: (id: number | string) => `/work-orders/${id}/pdf`,
    receipt: (id: number | string) => `/work-orders/${id}/receipt`,
    managerDecision: (id: number | string) => `/work-orders/${id}/manager-decision`,
    ceoDecision: (id: number | string) => `/work-orders/${id}/ceo-decision`,
    process: (id: number | string) => `/work-orders/${id}/process`,
    cancel: (id: number | string) => `/work-orders/${id}/cancel`,
  },
  // Salary slips — HR / ADMIN generate + email them; everyone reads their own (`mine`).
  salarySlips: {
    list: '/salary-slips',
    mine: '/salary-slips/mine',
    defaults: '/salary-slips/defaults',
    details: (id: number | string) => `/salary-slips/${id}`,
    pdf: (id: number | string) => `/salary-slips/${id}/pdf`,
    send: (id: number | string) => `/salary-slips/${id}/send`,
  },
  // Monthly payroll sheet — HR / ADMIN edit every cell, the accountant (PAYROLL) Tax and Paid.
  payroll: {
    sheet: '/payroll',
    workingDays: '/payroll/working-days',
    export: '/payroll/export',
    bankFile: '/payroll/bank-file',
    bankSalaryFile: '/payroll/bank-salary-file',
    deductionLedger: '/payroll/deduction-ledger',
    taxLedger: {
      monthly: '/payroll/tax-ledger/monthly',
      annual: '/payroll/tax-ledger/annual',
      employee: (employeeId: number | string) => `/payroll/tax-ledger/employee/${employeeId}`,
    },
    entry: (employeeId: number | string) => `/payroll/${employeeId}`,
    generate: (employeeId: number | string) => `/payroll/${employeeId}/generate`,
  },
  // Employee loans repaid in monthly instalments from salary.
  loans: {
    list: '/loans',
    cancel: (id: number | string) => `/loans/${id}/cancel`,
  },
  // Security held back from salary, paid back when an employee leaves.
  securityDeposits: {
    list: '/security-deposits',
    previous: (employeeId: number | string) => `/security-deposits/${employeeId}/previous`,
    payBack: (employeeId: number | string) => `/security-deposits/${employeeId}/pay-back`,
    undoPayBack: (employeeId: number | string) => `/security-deposits/${employeeId}/undo-pay-back`,
  },
  // About us — company details + CEO message (CEO / HR / ADMIN edit; photo upload is multipart 'file').
  about: {
    root: '/about',
    ceoPhoto: '/about/ceo-photo',
    myPolicyAck: '/about/policy/acknowledgement/mine',
    acknowledgePolicy: '/about/policy/acknowledge',
    policyAcks: '/about/policy/acknowledgements',
    remindPolicy: '/about/policy/remind',
  },
  // Dashboard 'Team status' table — CEO / HR / ADMIN: everyone; Team Leads: direct reports.
  teamStatus: '/dashboard/team-status',
  // Bookings — meetings, meeting rooms, pool table (+ rooms & tables HR / ADMIN manage).
  bookings: {
    list: '/bookings',
    upcomingMeetings: '/bookings/upcoming-meetings',
    availability: '/bookings/availability',
    people: '/bookings/people',
    calendarPeople: '/bookings/calendar-people',
    calendarLeaves: '/bookings/calendar-leaves',
    details: (id: number | string) => `/bookings/${id}`,
    cancel: (id: number | string) => `/bookings/${id}/cancel`,
    respond: (id: number | string) => `/bookings/${id}/respond`,
    resources: '/booking-resources',
    resource: (id: number | string) => `/booking-resources/${id}`,
    // Office off days — everyone reads; HR / ADMIN declare (cancels bookings that day) and remove.
    offDays: '/off-days',
    offDay: (id: number | string) => `/off-days/${id}`,
  },
  // In-app notifications (the bell in the header) — always the caller's own.
  notifications: {
    list: '/notifications',
    readAll: '/notifications/read-all',
    read: (id: number | string) => `/notifications/${id}/read`,
  },
  // Dashboard home — counts and chart series for the caller (personal / team / company).
  dashboard: '/dashboard',
  // Announcement board — CEO / ADMIN / HR post, everyone reads.
  announcements: {
    list: '/announcements',
    details: (id: number | string) => `/announcements/${id}`,
  },
  // Employee onboarding form — each user fills their own; HR / ADMIN record it.
  onboardingForms: {
    list: '/onboarding-forms',
    mine: '/onboarding-forms/mine',
    details: (id: number | string) => `/onboarding-forms/${id}`,
    hrRecord: (id: number | string) => `/onboarding-forms/${id}/hr-record`,
    pdf: (id: number | string) => `/onboarding-forms/${id}/pdf`,
  },
  // "HR sends a form" — HR / ADMIN send a form to employees; everyone sees theirs (`mine`).
  formAssignments: {
    list: '/form-assignments',
    mine: '/form-assignments/mine',
    complete: (id: number | string) => `/form-assignments/${id}/complete`,
    cancel: (id: number | string) => `/form-assignments/${id}/cancel`,
  },
  // Demo-only endpoints kept from the minimal-kit template (out of scope for BNW OMS Sprint 1,
  // not reachable from the app nav — see docs/FRONTEND_STATUS.md).
  chat: '/api/chat',
  kanban: '/api/kanban',
  calendar: '/api/calendar',
  mail: {
    list: '/api/mail/list',
    details: '/api/mail/details',
    labels: '/api/mail/labels',
  },
  post: {
    list: '/api/post/list',
    details: '/api/post/details',
    latest: '/api/post/latest',
    search: '/api/post/search',
  },
  product: {
    list: '/api/product/list',
    details: '/api/product/details',
    search: '/api/product/search',
  },
} as const;

// ----------------------------------------------------------------------

const axiosInstance = axios.create({
  baseURL: CONFIG.serverUrl,
  // Refresh token travels as an httpOnly cookie (see contract) — cookies must be sent/received.
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

type RetryableRequestConfig = InternalAxiosRequestConfig & { _retry?: boolean };

let refreshPromise: Promise<string | null> | null = null;

/**
 * Silent refresh: exchange the httpOnly refresh cookie for a new access token.
 * Uses a bare axios instance (not `axiosInstance`) to avoid re-triggering this same interceptor.
 */
async function refreshAccessToken(): Promise<string | null> {
  try {
    const res = await axios.post(
      `${CONFIG.serverUrl}${endpoints.auth.refresh}`,
      {},
      { withCredentials: true }
    );

    const accessToken = res?.data?.data?.accessToken as string | undefined;

    if (accessToken) {
      axiosInstance.defaults.headers.common.Authorization = `Bearer ${accessToken}`;
      return accessToken;
    }

    return null;
  } catch {
    return null;
  }
}

axiosInstance.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error?.config as RetryableRequestConfig | undefined;
    const status = error?.response?.status;
    const isAuthEndpoint = originalRequest?.url?.startsWith('/auth/');

    // On a 401 from a non-auth endpoint, try exactly one silent refresh, then retry the request.
    if (status === 401 && originalRequest && !originalRequest._retry && !isAuthEndpoint) {
      originalRequest._retry = true;

      refreshPromise = refreshPromise ?? refreshAccessToken();
      const newToken = await refreshPromise;
      refreshPromise = null;

      if (newToken) {
        originalRequest.headers = originalRequest.headers ?? {};
        (originalRequest.headers as Record<string, string>).Authorization = `Bearer ${newToken}`;
        return axiosInstance(originalRequest);
      }
    }

    const message =
      error?.response?.data?.error?.message ||
      error?.response?.data?.message ||
      error?.message ||
      'Something went wrong!';

    return Promise.reject(new Error(message));
  }
);

export default axiosInstance;

// ----------------------------------------------------------------------

export const fetcher = async <T = unknown>(
  args: string | [string, AxiosRequestConfig]
): Promise<T> => {
  try {
    const [url, config] = Array.isArray(args) ? args : [args, {}];

    const res = await axiosInstance.get<T>(url, config);

    return res.data;
  } catch (error) {
    console.error('Fetcher failed:', error);
    throw error;
  }
};
