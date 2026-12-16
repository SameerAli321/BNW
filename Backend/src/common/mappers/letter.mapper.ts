import { LetterTemplate, LetterFieldSchemaEntry } from '../../entities/letter-template.entity';
import { Letter } from '../../entities/letter.entity';
import { LetterEvent } from '../../entities/letter-event.entity';
import { Signature } from '../../entities/signature.entity';

export interface LetterTemplateDto {
  id: number;
  type: string;
  name: string;
  roleScope: string | null;
  fieldsSchema: LetterFieldSchemaEntry[];
  version: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * bodyHtml is omitted from the list DTO — it's template source, not needed by the
 * letter-creation UI (fieldsSchema only) or the letter detail UI (rendered PDF only). Per
 * docs/API_CONTRACT_SPRINT3.md DTOs section. GET /letter-templates/:id adds it back for the
 * admin edit form.
 */
export function toLetterTemplateDto(template: LetterTemplate): LetterTemplateDto {
  return {
    id: template.id,
    type: template.type,
    name: template.name,
    roleScope: template.roleScope,
    fieldsSchema: template.fieldsSchema,
    version: template.version,
    isActive: template.isActive,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}

export interface LetterEventDto {
  id: number;
  action: string;
  actorId: number;
  actorName: string;
  comment: string | null;
  createdAt: string;
}

/** Requires the `actor` relation to be loaded. */
export function toLetterEventDto(event: LetterEvent): LetterEventDto {
  return {
    id: event.id,
    action: event.action,
    actorId: event.actorId,
    actorName: event.actor ? `${event.actor.firstName} ${event.actor.lastName}` : '',
    comment: event.comment,
    createdAt: event.createdAt.toISOString(),
  };
}

export interface SignatureDto {
  id: number;
  signerId: number;
  signerName: string;
  signerRole: string;
  signedAt: string;
}

/** Requires the `signer` relation to be loaded. */
export function toSignatureDto(signature: Signature): SignatureDto {
  return {
    id: signature.id,
    signerId: signature.signerId,
    signerName: signature.signer
      ? `${signature.signer.firstName} ${signature.signer.lastName}`
      : '',
    signerRole: signature.signerRole,
    signedAt: signature.signedAt.toISOString(),
  };
}

export interface LetterDto {
  id: number;
  templateId: number;
  templateName: string;
  type: string;
  subjectUserId: number | null;
  subjectCandidateId: number | null;
  /** True while the letter belongs to a hiring candidate with no account yet. */
  isCandidate: boolean;
  subjectName: string;
  preparedBy: number;
  preparedByName: string;
  fieldValues: Record<string, string>;
  status: string;
  hasPdf: boolean;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
  events?: LetterEventDto[];
  signatures?: SignatureDto[];
  /** The letter's Notes, printed above the sign-off — GET /letters/:id only. */
  notes?: string;
  /**
   * The letter's wording for the edit box (names already filled in) — GET /letters/:id only, and
   * only to HR / Admin / CEO while the letter can still be edited.
   */
  bodyHtml?: string;
  /** True when HR rewrote this letter's wording instead of using the template's. */
  hasCustomBody: boolean;
}

/**
 * Who POST /letters/:id/send-to-employee emailed. Employee emails go out in the background
 * (QUEUED); candidate emails are sent straight away so the real SMTP outcome is known.
 */
export interface LetterDeliveryDto {
  recipientType: 'EMPLOYEE' | 'CANDIDATE';
  emailedTo: string | null;
  emailStatus: 'QUEUED' | 'SENT' | 'FAILED' | 'NOT_CONFIGURED' | 'SKIPPED';
  /** Set when the email did not (or may not) reach the recipient. */
  warning: string | null;
}

/**
 * Requires the `template`, `subjectUser`, `subjectCandidate`, `preparedByUser` relations to be
 * loaded. `events`/
 * `signatures` are only populated by the caller for GET /letters/:id, not the list endpoint.
 */
export function toLetterDto(
  letter: Letter,
  extras?: {
    events?: LetterEventDto[];
    signatures?: SignatureDto[];
    notes?: string;
    bodyHtml?: string;
  },
): LetterDto {
  return {
    id: letter.id,
    templateId: letter.templateId,
    templateName: letter.template?.name ?? '',
    type: letter.type,
    subjectUserId: letter.subjectUserId,
    subjectCandidateId: letter.subjectCandidateId ?? null,
    isCandidate: letter.subjectUserId == null,
    subjectName: letter.subjectUser
      ? `${letter.subjectUser.firstName} ${letter.subjectUser.lastName}`
      : (letter.subjectCandidate?.name ?? ''),
    preparedBy: letter.preparedBy,
    preparedByName: letter.preparedByUser
      ? `${letter.preparedByUser.firstName} ${letter.preparedByUser.lastName}`
      : '',
    fieldValues: letter.fieldValues ?? {},
    status: letter.status,
    hasPdf: !!letter.pdfPath,
    currentVersion: letter.currentVersion,
    createdAt: letter.createdAt.toISOString(),
    updatedAt: letter.updatedAt.toISOString(),
    ...(extras?.events ? { events: extras.events } : {}),
    ...(extras?.signatures ? { signatures: extras.signatures } : {}),
    ...(extras?.notes !== undefined ? { notes: extras.notes } : {}),
    ...(extras?.bodyHtml !== undefined ? { bodyHtml: extras.bodyHtml } : {}),
    hasCustomBody: letter.bodyHtml != null,
  };
}
