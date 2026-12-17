import { randomUUID } from 'crypto';
import { join } from 'path';
import { readFile, writeFile } from 'fs/promises';
import { Injectable } from '@nestjs/common';
import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { Letter } from '../entities/letter.entity';
import { LetterTemplate, LetterFieldSchemaEntry } from '../entities/letter-template.entity';
import { Signature } from '../entities/signature.entity';
import { User } from '../entities/user.entity';
import { EmployeeProfile } from '../entities/employee-profile.entity';
import { RoleName } from '../common/enums/role.enum';
import { Gender } from '../common/enums/gender.enum';
import { LetterTemplateType } from '../common/enums/letter-template-type.enum';
import { ensureLettersDirExists, LETTERS_DIR } from './letter-pdf.storage';

const COMPANY_NAME = 'BNW Consultants (SMC-PRIVATE) Limited';

// Letterhead, as on the owner-supplied company letters (logo + contacts, green/blue rule, website
// and green address bar footer on every page).
const LETTERHEAD_MARK_PATH = join(process.cwd(), 'assets', 'letterhead', 'bnw-mark.png');
const LETTERHEAD = {
  subtitle: 'CONSULTANTS (SMC-PRIVATE) LIMITED',
  contacts: ['+92 51 2723510', '+44 20 8648 0800', 'info@bnwconsultants.com'],
  website: 'www.bnwconsultants.com',
  address: '427, Street 5/2, Block D, National Police Foundation, O9 PWD, Islamabad',
};
const BRAND_GREEN = rgb(0.42, 0.76, 0.27);
const BRAND_BLUE = rgb(0.11, 0.38, 0.72);

// Keys resolvable from the subject User — usable as `{{key}}` in any template body, whether or not
// the template lists them in fieldsSchema.
const AUTO_FIELD_KEYS = [
  'employee.fullName',
  'employee.firstName',
  'employee.lastName',
  'employee.designation',
  'employee.email',
  'employee.employeeCode',
  'employee.department',
  'employee.joinDate',
  'employee.cnic',
  'employee.managerName',
  'employee.salary',
  'employee.relation',
  'employee.he',
  'employee.He',
  'employee.his',
  'employee.His',
  'employee.him',
  'employee.title',
];

// Gendered wording from the E-record profile; unknown/unset gender keeps the letter's "he/she".
const GENDERED: Record<string, { MALE: string; FEMALE: string; fallback: string }> = {
  'employee.relation': { MALE: 'Son', FEMALE: 'Daughter', fallback: 'Son/Daughter' },
  'employee.he': { MALE: 'he', FEMALE: 'she', fallback: 'he/she' },
  'employee.He': { MALE: 'He', FEMALE: 'She', fallback: 'He/She' },
  'employee.his': { MALE: 'his', FEMALE: 'her', fallback: 'his/her' },
  'employee.His': { MALE: 'His', FEMALE: 'Her', fallback: 'His/Her' },
  'employee.him': { MALE: 'him', FEMALE: 'her', fallback: 'him/her' },
  'employee.title': { MALE: 'Mr.', FEMALE: 'Ms.', fallback: 'Mr./Ms.' },
};

/** 'YYYY-MM-DD' -> "5 July 2024"; anything unparseable is returned as-is. */
function formatDateOnly(value: string | null): string {
  if (!value) return '';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : formatLetterDate(date);
}

/**
 * Resolves an auto-filled field's value from the subject User entity (and their E-record profile,
 * for CNIC and gendered wording). Per docs/API_CONTRACT_SPRINT3.md, auto-fields pull from the
 * employee record (e.g. `employee.fullName`, `employee.designation`) and are never stored in
 * `letters.fieldValues` — they're resolved fresh at render time so they always reflect the
 * current user record.
 */
function resolveAutoFieldValue(
  key: string,
  subject: User,
  profile: EmployeeProfile | null = null,
): string {
  const gendered = GENDERED[key];
  if (gendered) {
    const gender = profile?.gender;
    return gender === Gender.MALE || gender === Gender.FEMALE
      ? gendered[gender]
      : gendered.fallback;
  }
  switch (key) {
    case 'employee.fullName':
      return `${subject.firstName} ${subject.lastName}`;
    case 'employee.firstName':
      return subject.firstName;
    case 'employee.lastName':
      return subject.lastName;
    case 'employee.designation':
      return subject.designation ?? '';
    case 'employee.email':
      return subject.email;
    case 'employee.employeeCode':
      return subject.employeeCode ?? '';
    case 'employee.department':
      return subject.department?.name ?? '';
    case 'employee.joinDate':
      return formatDateOnly(subject.joinDate);
    case 'employee.cnic':
      return profile?.nationalId ?? '';
    // Needs the subject's `manager` relation loaded.
    case 'employee.managerName':
      return subject.manager ? `${subject.manager.firstName} ${subject.manager.lastName}` : '';
    case 'employee.salary':
      return subject.currentSalary != null
        ? `PKR ${Number(subject.currentSalary).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
        : '';
    default:
      return '';
  }
}

/**
 * Resolves the full set of field values (auto-filled + manual) for a letter, in the template's
 * fieldsSchema order. Used both by rendering and by the signature's documentHash. HR can type over
 * an auto-filled field (e.g. a candidate's job title, which has no employee record yet) — a
 * non-blank value in `manualValues` wins; blank keeps the value from the employee record.
 */
export function resolveLetterFieldValues(
  fieldsSchema: LetterFieldSchemaEntry[],
  manualValues: Record<string, string>,
  subject: User,
  profile: EmployeeProfile | null = null,
): Array<{ key: string; label: string; value: string }> {
  return fieldsSchema.map((entry) => {
    const typed = manualValues[entry.key];
    const value = entry.autoFilled
      ? typed?.trim()
        ? typed
        : resolveAutoFieldValue(entry.key, subject, profile)
      : (typed ?? entry.defaultValue ?? '');
    return { key: entry.key, label: entry.label, value };
  });
}

/**
 * Puts the letter's notes in a "Notes:" paragraph before the closing line ("Yours sincerely," etc.),
 * or at the end of the body when there's no closing line.
 */
function withNotes(bodyHtml: string, notes: string[]): string {
  const text = notes.map((n) => n.trim()).filter(Boolean);
  if (!text.length) return bodyHtml;
  const html =
    '<p><strong>Notes:</strong><br/>' +
    text.map((n) => escapeHtml(n).replace(/\r?\n/g, '<br/>')).join('<br/>') +
    '</p>';
  const closings = [
    ...bodyHtml.matchAll(/<p[^>]*>\s*(?:yours\s+)?(?:sincerely|faithfully|regards)[^<]*<\/p>/gi),
  ];
  const closing = closings[closings.length - 1];
  if (closing?.index === undefined) return bodyHtml + html;
  return bodyHtml.slice(0, closing.index) + html + bodyHtml.slice(closing.index);
}

function formatLetterDate(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Replaces `{{key}}` tokens (and the legacy literal `[Date]`) in a template body. Values are
 * HTML-escaped and their line breaks kept, so free-text fields like `feedback` render as typed. A
 * token with no value renders as a blank line to fill, so gaps are obvious in a preview. A list
 * item that is just a token (`<li>{{jobDuties}}</li>`) becomes one bullet per line of its value.
 */
export function fillLetterPlaceholders(bodyHtml: string, values: Record<string, string>): string {
  const toHtml = (key: string) => {
    const value = values[key]?.trim();
    return value ? escapeHtml(value).replace(/\r?\n/g, '<br/>') : '__________';
  };
  return bodyHtml
    .replace(/<li>\s*\{\{\s*([\w.]+)\s*\}\}\s*<\/li>/g, (_, key: string) => {
      const items = (values[key] ?? '')
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*[-*•]\s*/, '').trim())
        .filter(Boolean);
      return items.length
        ? items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')
        : '<li>__________</li>';
    })
    .replace(/\[Date\]/g, () => toHtml('date'))
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => toHtml(key));
}

/** The wording a letter is printed from: its own text if HR rewrote it, else its template's. */
export function letterBodySource(letter: Letter, template: LetterTemplate): string {
  return letter.bodyHtml ?? template.bodyHtml ?? '';
}

/** Every `{{key}}` value for a letter: company, CEO, the subject's record and the typed fields. */
export function letterPlaceholderValues(
  letter: Letter,
  template: LetterTemplate,
  subject: User,
  profile: EmployeeProfile | null,
  extra: { date: string; ceoName: string },
): Record<string, string> {
  const values: Record<string, string> = {
    date: extra.date,
    'company.name': COMPANY_NAME,
    'ceo.name': extra.ceoName,
  };
  for (const key of AUTO_FIELD_KEYS) {
    values[key] = resolveAutoFieldValue(key, subject, profile);
  }
  for (const field of resolveLetterFieldValues(
    template.fieldsSchema,
    letter.fieldValues ?? {},
    subject,
    profile,
  )) {
    values[field.key] = field.value;
  }
  return values;
}

/**
 * The letter's text for HR to edit, reading as it will print: names, dates and fields already
 * filled in. `{{date}}` stays a placeholder, because the letter is dated the day the CEO signs.
 */
export function editableLetterBody(
  letter: Letter,
  template: LetterTemplate,
  subject: User,
  profile: EmployeeProfile | null,
): string {
  if (letter.bodyHtml != null) return letter.bodyHtml;
  // Filled values aren't re-scanned, so these come out as the literal placeholders.
  const values = letterPlaceholderValues(letter, template, subject, profile, {
    date: '{{date}}',
    ceoName: '{{ceo.name}}',
  });
  return fillLetterPlaceholders(template.bodyHtml ?? '', values);
}

type TextRun = { text: string; bold: boolean; italic: boolean; underline: boolean };
type TextAlign = 'left' | 'center' | 'right' | 'justify';
type TextBlock = {
  kind: 'text';
  /** p = paragraph, h1 = centred title, h2 = section heading with a rule, li = bullet item */
  style: 'p' | 'h1' | 'h2' | 'li';
  align: TextAlign;
  runs: TextRun[];
};
type TableCell = { header: boolean; runs: TextRun[] };
type TableBlock = { kind: 'table'; rows: TableCell[][] };
type BodyBlock = TextBlock | TableBlock;

function parseInlineRuns(html: string): TextRun[] {
  const runs: TextRun[] = [];
  let bold = 0;
  let italic = 0;
  let underline = 0;
  for (const part of html.split(/(<[^>]+>)/)) {
    if (!part) continue;
    if (part.startsWith('<')) {
      const tag = /^<\s*(\/)?\s*([a-z0-9]+)/i.exec(part);
      if (!tag) continue;
      const delta = tag[1] ? -1 : 1;
      const name = tag[2].toLowerCase();
      if (name === 'strong' || name === 'b') bold = Math.max(0, bold + delta);
      else if (name === 'em' || name === 'i') italic = Math.max(0, italic + delta);
      else if (name === 'u' || name === 'ins') underline = Math.max(0, underline + delta);
      else if (name === 'br') {
        runs.push({ text: '\n', bold: false, italic: false, underline: false });
      }
      continue;
    }
    const text = decodeEntities(part.replace(/\s+/g, ' '));
    if (text) runs.push({ text, bold: bold > 0, italic: italic > 0, underline: underline > 0 });
  }
  return runs;
}

/**
 * Minimal HTML -> blocks: `<p>` (honouring `text-align`), `<h1>`, `<h2>`/`<h3>`, `<ul>`/`<ol>` of
 * `<li>`, and `<table>` of `<tr>` with `<th>`/`<td>` cells — bold/italic/`<br>` inline. Text
 * outside those tags is split into paragraphs on blank lines, so a plain-text body typed into the
 * template editor still lays out sensibly.
 */
function parseBodyBlocks(html: string): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  const pushLoose = (text: string) => {
    for (const chunk of text.split(/\r?\n\s*\r?\n/)) {
      if (chunk.replace(/<[^>]+>/g, '').trim()) {
        blocks.push({
          kind: 'text',
          style: 'p',
          align: 'left',
          runs: parseInlineRuns(chunk.replace(/\r?\n/g, '<br/>')),
        });
      }
    }
  };
  const blockRe = /<(p|h1|h2|h3|ul|ol|table)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html))) {
    pushLoose(html.slice(last, match.index));
    const [, rawTag, attrs, inner] = match;
    const tag = rawTag.toLowerCase();
    if (tag === 'ul' || tag === 'ol') {
      for (const item of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        blocks.push({
          kind: 'text',
          style: 'li',
          align: 'left',
          runs: parseInlineRuns(item[1]),
        });
      }
    } else if (tag === 'table') {
      const rows = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
        [...row[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((cell) => ({
          header: cell[1].toLowerCase() === 'th',
          runs: parseInlineRuns(cell[2]),
        })),
      );
      if (rows.some((row) => row.length)) blocks.push({ kind: 'table', rows });
    } else {
      // The alignment chosen in the editor (style="text-align: …"); a title is centred by default.
      const align = /text-align\s*:\s*(left|center|right|justify)/i
        .exec(attrs)?.[1]
        .toLowerCase() as TextAlign | undefined;
      blocks.push({
        kind: 'text',
        style: tag === 'h1' ? 'h1' : tag === 'p' ? 'p' : 'h2',
        align: align ?? (tag === 'h1' ? 'center' : 'left'),
        runs: parseInlineRuns(inner),
      });
    }
    last = blockRe.lastIndex;
  }
  pushLoose(html.slice(last));
  return blocks;
}

/**
 * Renders a letter as an A4 PDF with pdf-lib, per docs/API_CONTRACT_SPRINT3.md scope cut #4 (no
 * puppeteer — headless Chromium is unreliable to provision in a sandboxed build environment).
 * Lays out the template's `bodyHtml` with placeholders filled in, under the company letterhead, then
 * appends the CEO signature block (and the employee's acknowledgement once they've signed).
 * Supports the subset of HTML the templates use: `<p>` (with text-align), `<strong>`/`<b>`,
 * `<em>`/`<i>`, `<br>`.
 */
@Injectable()
export class LetterPdfRendererService {
  /**
   * Renders (or re-renders) a letter's PDF from its current fieldValues and signatures, saves it
   * under uploads/letters/, and returns the path relative to the uploads root (same convention as
   * EmployeeDocument.filePath). `signatures` needs the `signer` relation loaded; `profile` is the
   * subject's E-record profile (CNIC, gender), if they have one. `notes` are the "Notes" written
   * when the letter was created — printed in the letter for everyone (client decision, Nov 2026).
   */
  async render(
    letter: Letter,
    template: LetterTemplate,
    subject: User,
    signatures: Signature[] = [],
    profile: EmployeeProfile | null = null,
    notes: string[] = [],
  ): Promise<string> {
    const ceoSignature = signatures.find((s) => s.signerRole === RoleName.CEO) ?? null;
    const employeeSignature =
      signatures.find((s) => s.signerId === letter.subjectUserId && s !== ceoSignature) ?? null;
    const signerName = (s: Signature) =>
      s.signer ? `${s.signer.firstName} ${s.signer.lastName}` : s.signatureText;

    // The letter is dated the day the CEO signs it; until then, today (previews).
    const values = letterPlaceholderValues(letter, template, subject, profile, {
      date: formatLetterDate(ceoSignature?.signedAt ?? new Date()),
      ceoName: ceoSignature ? signerName(ceoSignature) : '',
    });
    const blocks = parseBodyBlocks(
      withNotes(fillLetterPlaceholders(letterBodySource(letter, template), values), notes),
    );

    // Lays the whole letter out with the body text and its spacing scaled by `s` (1 = normal).
    const build = async (s: number): Promise<PDFDocument> => {
      const pdfDoc = await PDFDocument.create();
      pdfDoc.setTitle(`${template.name} — ${values['employee.fullName']}`);
      // Body in Times, like the owner's letters; the letterhead itself uses Helvetica.
      const fonts = {
        regular: await pdfDoc.embedFont(StandardFonts.TimesRoman),
        bold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
        italic: await pdfDoc.embedFont(StandardFonts.TimesRomanItalic),
        boldItalic: await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic),
        signature: await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic),
        headRegular: await pdfDoc.embedFont(StandardFonts.Helvetica),
        headBold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
      };
      const mark = await pdfDoc.embedPng(await readFile(LETTERHEAD_MARK_PATH));
      const fontFor = (run: { bold: boolean; italic: boolean }) =>
        run.bold
          ? run.italic
            ? fonts.boldItalic
            : fonts.bold
          : run.italic
            ? fonts.italic
            : fonts.regular;

      // Standard fonts are WinAnsi-only; swap anything outside that set rather than throwing.
      const charsets = new Map<PDFFont, Set<number>>();
      const safeText = (font: PDFFont, text: string) => {
        let charset = charsets.get(font);
        if (!charset) {
          charset = new Set(font.getCharacterSet());
          charsets.set(font, charset);
        }
        return Array.from(text, (ch) => (charset!.has(ch.codePointAt(0)!) ? ch : '?')).join('');
      };

      const pageWidth = 595.28; // A4 portrait, points
      const pageHeight = 841.89;
      const margin = 62;
      const contentWidth = pageWidth - margin * 2;
      const contentTop = pageHeight - 150; // below the letterhead rule
      const contentBottom = 125; // above the website line + address bar
      const black = rgb(0, 0, 0);
      const grey = rgb(0.45, 0.45, 0.45);
      const white = rgb(1, 1, 1);

      // Letterhead + footer, drawn on every page.
      const drawLetterhead = (p: PDFPage) => {
        // Logo: round mark, green "BNW", blue company line.
        p.drawImage(mark, { x: margin, y: pageHeight - 94, width: 34, height: 34 });
        p.drawText('BNW', {
          x: margin + 40,
          y: pageHeight - 92,
          size: 40,
          font: fonts.headBold,
          color: BRAND_GREEN,
        });
        p.drawText(LETTERHEAD.subtitle, {
          x: margin,
          y: pageHeight - 104,
          size: 6.6,
          font: fonts.headBold,
          color: BRAND_BLUE,
        });

        // Contacts, top right, each with a small green icon tile.
        const contactX = pageWidth - margin - 170;
        LETTERHEAD.contacts.forEach((line, i) => {
          const lineY = pageHeight - 72 - i * 14.5;
          p.drawRectangle({ x: contactX, y: lineY - 1.5, width: 9, height: 9, color: BRAND_GREEN });
          p.drawText(line, {
            x: contactX + 15,
            y: lineY,
            size: 9.5,
            font: fonts.headRegular,
            color: BRAND_BLUE,
          });
        });

        // Two-tone rule under the header: green, then blue on the right.
        const ruleY = pageHeight - 114;
        const split = margin + contentWidth * 0.62;
        p.drawLine({
          start: { x: margin - 14, y: ruleY },
          end: { x: split, y: ruleY },
          thickness: 3,
          color: BRAND_GREEN,
        });
        p.drawLine({
          start: { x: split, y: ruleY },
          end: { x: pageWidth - margin + 6, y: ruleY },
          thickness: 3,
          color: BRAND_BLUE,
        });

        // Footer: website line, then the rounded green address bar.
        const siteSize = 10.5;
        const siteWidth = fonts.headRegular.widthOfTextAtSize(LETTERHEAD.website, siteSize);
        const siteX = (pageWidth - siteWidth) / 2 + 8;
        p.drawRectangle({ x: siteX - 16, y: 100, width: 10, height: 10, color: BRAND_GREEN });
        p.drawText(LETTERHEAD.website, {
          x: siteX,
          y: 101,
          size: siteSize,
          font: fonts.headRegular,
          color: BRAND_BLUE,
        });

        const barX = margin;
        const barW = contentWidth;
        const barH = 26;
        const barTop = 88; // from the bottom edge
        const r = barH / 2;
        p.drawSvgPath(
          `M ${r} 0 H ${barW - r} A ${r} ${r} 0 0 1 ${barW - r} ${barH} H ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`,
          { x: barX, y: barTop, color: BRAND_GREEN },
        );
        const addrSize = 9.5;
        const addrWidth = fonts.headRegular.widthOfTextAtSize(LETTERHEAD.address, addrSize);
        const addrX = barX + (barW - addrWidth) / 2 + 7;
        const addrY = barTop - barH / 2 - addrSize / 2 + 2.5;
        p.drawRectangle({ x: addrX - 15, y: addrY - 1, width: 9, height: 9, color: white });
        p.drawText(LETTERHEAD.address, {
          x: addrX,
          y: addrY,
          size: addrSize,
          font: fonts.headRegular,
          color: white,
        });
      };

      const addPage = () => {
        const p = pdfDoc.addPage([pageWidth, pageHeight]);
        drawLetterhead(p);
        return p;
      };
      let page: PDFPage = addPage();
      let y = contentTop;

      const ensureSpace = (height: number) => {
        if (y - height < contentBottom) {
          page = addPage();
          y = contentTop;
        }
      };
      const drawSimple = (
        text: string,
        opts: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb> } = {},
      ) => {
        const font = opts.font ?? fonts.regular;
        const size = (opts.size ?? 11) * s;
        ensureSpace(size * 1.5);
        y -= size;
        page.drawText(safeText(font, text), {
          x: margin,
          y,
          size,
          font,
          color: opts.color ?? black,
        });
        y -= size * 0.5;
      };

      // Body
      type Word = { text: string; font: PDFFont; spaceBefore: boolean; underline: boolean };
      /** A wrapped line; `hardBreak` = it ends at a <br>, so a justified paragraph doesn't stretch it. */
      type Line = Word[] & { hardBreak?: boolean };
      const lineWidthOf = (line: Word[], size: number) =>
        line.reduce(
          (w, wd) =>
            w +
            wd.font.widthOfTextAtSize(wd.text, size) +
            (wd.spaceBefore ? wd.font.widthOfTextAtSize(' ', size) : 0),
          0,
        );
      /** Word-wraps runs into lines that fit `maxWidth`; `pick` chooses each run's font. */
      const wrapRuns = (
        runs: TextRun[],
        maxWidth: number,
        size: number,
        pick: (run: TextRun) => PDFFont,
      ): Line[] => {
        const lines: Line[] = [[]];
        let pendingSpace = false;
        for (const run of runs) {
          if (run.text === '\n') {
            lines[lines.length - 1].hardBreak = true;
            lines.push([]);
            pendingSpace = false;
            continue;
          }
          const font = pick(run);
          for (const piece of run.text.split(/( +)/)) {
            if (!piece) continue;
            if (piece.startsWith(' ')) {
              pendingSpace = true;
              continue;
            }
            const text = safeText(font, piece);
            const line = lines[lines.length - 1];
            const word = {
              text,
              font,
              spaceBefore: pendingSpace && line.length > 0,
              underline: run.underline,
            };
            const wordWidth =
              font.widthOfTextAtSize(text, size) +
              (word.spaceBefore ? font.widthOfTextAtSize(' ', size) : 0);
            if (line.length > 0 && lineWidthOf(line, size) + wordWidth > maxWidth) {
              lines.push([{ ...word, spaceBefore: false }]);
            } else {
              line.push(word);
            }
            pendingSpace = false;
          }
        }
        return lines;
      };
      /**
       * Draws one wrapped line with its top at `top`. `extraGap` widens every space (justify);
       * underlined words get a line under them, running under the spaces between them too.
       */
      const drawWords = (line: Word[], x: number, top: number, size: number, extraGap = 0) => {
        const baseline = top - size;
        const underlineAt = (from: number, to: number) =>
          page.drawLine({
            start: { x: from, y: baseline - size * 0.12 },
            end: { x: to, y: baseline - size * 0.12 },
            thickness: Math.max(0.5, size * 0.055),
            color: black,
          });
        // Draw each same-font, same-underline stretch as one string — pdf-lib's measured widths
        // include kerning but drawn text doesn't, so positioning word by word makes words run
        // together. Justified lines are the exception: each space is widened, so words are drawn
        // one by one.
        let i = 0;
        while (i < line.length) {
          const { font, underline } = line[i];
          if (line[i].spaceBefore) {
            const gap = font.widthOfTextAtSize(' ', size) + extraGap;
            // Underline the space too when it sits between two underlined words.
            if (underline && i > 0 && line[i - 1].underline) underlineAt(x, x + gap);
            x += gap;
          }
          let text = line[i].text;
          i += 1;
          while (
            !extraGap &&
            i < line.length &&
            line[i].font === font &&
            line[i].underline === underline
          ) {
            text += (line[i].spaceBefore ? ' ' : '') + line[i].text;
            i += 1;
          }
          const width = font.widthOfTextAtSize(text, size);
          page.drawText(text, { x, y: baseline, size, font, color: black });
          if (underline) underlineAt(x, x + width);
          x += width;
        }
      };

      /** Left edge and extra space per gap for a line, for the block's chosen alignment. */
      const placeLine = (
        line: Line,
        isLast: boolean,
        align: TextAlign,
        left: number,
        width: number,
        size: number,
      ) => {
        const used = lineWidthOf(line, size);
        if (align === 'right') return { x: left + width - used, extraGap: 0 };
        if (align === 'center') return { x: left + (width - used) / 2, extraGap: 0 };
        const gaps = line.filter((w) => w.spaceBefore).length;
        // Justify: spread every line but the paragraph's last, and lines ending at a line break.
        if (align === 'justify' && !isLast && !line.hardBreak && gaps > 0) {
          return { x: left, extraGap: (width - used) / gaps };
        }
        return { x: left, extraGap: 0 };
      };

      const headingFont = () => fonts.headBold;
      const ruleGrey = rgb(0.8, 0.8, 0.8);
      for (const [index, block] of blocks.entries()) {
        const previous = blocks[index - 1];
        if (block.kind === 'table') {
          // Bordered two-column table (label | value), header cells shaded — the contract's
          // "Employee details" grid. Each row is kept whole on one page.
          const cellSize = 10.5 * s;
          const cellLine = 14 * s;
          const pad = 6 * s;
          const columns = Math.max(...block.rows.map((row) => row.length), 1);
          const widths =
            columns === 2
              ? [contentWidth * 0.35, contentWidth * 0.65]
              : Array.from({ length: columns }, () => contentWidth / columns);
          for (const row of block.rows) {
            const cells = row.map((cell, i) => ({
              cell,
              lines: wrapRuns(cell.runs, widths[i] - pad * 2, cellSize, (run) =>
                cell.header || run.bold ? fonts.bold : run.italic ? fonts.italic : fonts.regular,
              ),
            }));
            const rowHeight =
              Math.max(...cells.map((c) => c.lines.length), 1) * cellLine + pad * 2 - 2;
            ensureSpace(rowHeight);
            let x = margin;
            cells.forEach(({ cell, lines }, i) => {
              page.drawRectangle({
                x,
                y: y - rowHeight,
                width: widths[i],
                height: rowHeight,
                color: cell.header ? rgb(0.95, 0.95, 0.95) : white,
                borderColor: ruleGrey,
                borderWidth: 0.75,
              });
              lines.forEach((line, n) =>
                drawWords(line, x + pad, y - pad - n * cellLine, cellSize),
              );
              x += widths[i];
            });
            y -= rowHeight;
          }
          y -= 14 * s;
          continue;
        }

        if (block.style === 'h1') {
          const hSize = 17 * s;
          const hLines = wrapRuns(block.runs, contentWidth, hSize, headingFont);
          hLines.forEach((line, n) => {
            ensureSpace(26 * s);
            const at = placeLine(
              line,
              n === hLines.length - 1,
              block.align,
              margin,
              contentWidth,
              hSize,
            );
            drawWords(line, at.x, y, hSize, at.extraGap);
            y -= 26 * s;
          });
          y -= 4 * s;
          continue;
        }

        if (block.style === 'h2') {
          // Section heading with a thin rule under it; kept on the page with the text that follows.
          const hSize = 10.5 * s;
          ensureSpace(60 * s);
          y -= 4 * s;
          const hLines = wrapRuns(block.runs, contentWidth, hSize, headingFont);
          hLines.forEach((line, n) => {
            const at = placeLine(
              line,
              n === hLines.length - 1,
              block.align,
              margin,
              contentWidth,
              hSize,
            );
            drawWords(line, at.x, y, hSize, at.extraGap);
            y -= 15 * s;
          });
          y -= 2;
          page.drawLine({
            start: { x: margin, y },
            end: { x: margin + contentWidth, y },
            thickness: 0.75,
            color: ruleGrey,
          });
          y -= 10 * s;
          continue;
        }

        const size = 11.5 * s;
        // A paragraph straight after a bullet list gets a little air.
        if (block.style === 'p' && previous?.kind === 'text' && previous.style === 'li') y -= 6 * s;
        const lineHeight = (block.style === 'li' ? 15.5 : 16) * s;
        const indent = block.style === 'li' ? 24 : 0;
        const lines = wrapRuns(block.runs, contentWidth - indent, size, fontFor);
        lines.forEach((line, n) => {
          ensureSpace(lineHeight);
          if (block.style === 'li' && n === 0) {
            page.drawText('•', { x: margin + 10, y: y - size, size, font: fonts.regular });
          }
          const at = placeLine(
            line,
            n === lines.length - 1,
            block.align,
            margin + indent,
            contentWidth - indent,
            size,
          );
          drawWords(line, at.x, y, size, at.extraGap);
          y -= lineHeight;
        });
        y -= (block.style === 'li' ? 3 : 8) * s; // paragraph spacing
      }

      const navy = rgb(0.08, 0.17, 0.45);
      const drawAt = (
        text: string,
        x: number,
        baseline: number,
        opts: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb> } = {},
      ) => {
        const font = opts.font ?? fonts.regular;
        page.drawText(safeText(font, text), {
          x,
          y: baseline,
          size: opts.size ?? 11,
          font,
          color: opts.color ?? black,
        });
      };

      if (letter.type === LetterTemplateType.CONTRACT) {
        // Contract: two signature lines side by side, as on the company's contract — the employee on
        // the left, the authorised company representative (the CEO) on the right.
        ensureSpace(170);
        y -= 50;
        const lineY = y;
        const columnWidth = 205;
        const leftX = margin;
        const rightX = margin + contentWidth / 2 + 12;
        if (employeeSignature) {
          drawAt(employeeSignature.signatureText, leftX, lineY + 8, {
            font: fonts.signature,
            size: 18,
            color: navy,
          });
        }
        if (ceoSignature) {
          drawAt(ceoSignature.signatureText, rightX, lineY + 8, {
            font: fonts.signature,
            size: 18,
            color: navy,
          });
        } else {
          drawAt('[Awaiting CEO signature]', rightX, lineY + 8, {
            font: fonts.italic,
            size: 10,
            color: grey,
          });
        }
        for (const x of [leftX, rightX]) {
          page.drawLine({
            start: { x, y: lineY },
            end: { x: x + columnWidth, y: lineY },
            thickness: 0.75,
            color: black,
          });
        }
        const left = [
          { text: 'Employee Signature' },
          { text: '' },
          { text: `Name: ${values['employee.fullName']}` },
          ...(employeeSignature
            ? [
                {
                  text: `Digitally signed on ${employeeSignature.signedAt.toUTCString()}`,
                  small: true,
                },
              ]
            : []),
        ];
        const right = [
          { text: 'Authorised Company Representative' },
          ...(ceoSignature ? [{ text: `Name: ${signerName(ceoSignature)}` }] : [{ text: '' }]),
          { text: 'For BNW Chartered Accountants' },
          ...(ceoSignature
            ? [{ text: `Digitally signed on ${ceoSignature.signedAt.toUTCString()}`, small: true }]
            : []),
        ];
        for (const [x, items] of [
          [leftX, left],
          [rightX, right],
        ] as const) {
          let baseline = lineY - 18;
          for (const item of items) {
            if (item.text) {
              drawAt(item.text, x, baseline, {
                size: 'small' in item ? 8 : 11,
                color: 'small' in item ? grey : black,
              });
            }
            baseline -= 'small' in item ? 12 : 17;
          }
        }
        y = lineY - 18 - 17 * 4;
      } else {
        // CEO signature block — kept together on one page.
        ensureSpace(110 * s);
        if (ceoSignature) {
          drawSimple(ceoSignature.signatureText, { font: fonts.signature, size: 22, color: navy });
        } else {
          y -= 10 * s;
          drawSimple('[Awaiting CEO signature]', { font: fonts.italic, size: 10, color: grey });
        }
        page.drawLine({
          start: { x: margin, y },
          end: { x: margin + 200, y },
          thickness: 0.75,
          color: black,
        });
        y -= 4;
        if (ceoSignature) drawSimple(signerName(ceoSignature), { font: fonts.bold });
        drawSimple('Chief Executive Officer');
        drawSimple(COMPANY_NAME);
        if (ceoSignature) {
          drawSimple(`Digitally signed on ${ceoSignature.signedAt.toUTCString()}`, {
            size: 8,
            color: grey,
          });
        }

        // Employee acknowledgement, once they've signed.
        if (employeeSignature) {
          y -= 20 * s;
          ensureSpace(90 * s);
          drawSimple('Acknowledged and received by', { font: fonts.bold, size: 10 });
          drawSimple(employeeSignature.signatureText, {
            font: fonts.signature,
            size: 18,
            color: navy,
          });
          drawSimple(signerName(employeeSignature), { size: 10 });
          drawSimple(`Digitally signed on ${employeeSignature.signedAt.toUTCString()}`, {
            size: 8,
            color: grey,
          });
        }
      }
      return pdfDoc;
    };

    // A letter should fit on one page. If it spills over (e.g. HR rewrote it a little longer),
    // shrink the body text and spacing in small steps, down to about 9.5pt, until it fits.
    // Contracts are multi-page by design and keep the normal size.
    let pdfDoc = await build(1);
    if (letter.type !== LetterTemplateType.CONTRACT && pdfDoc.getPageCount() > 1) {
      for (const s of [0.96, 0.92, 0.88, 0.85, 0.82]) {
        const smaller = await build(s);
        if (smaller.getPageCount() === 1) {
          pdfDoc = smaller;
          break;
        }
      }
    }

    const bytes = await pdfDoc.save();

    ensureLettersDirExists();
    const filename = `${randomUUID()}.pdf`;
    await writeFile(join(LETTERS_DIR, filename), bytes);

    return join('letters', filename);
  }
}
