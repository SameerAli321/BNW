import type { PolicyBlock, PolicySection } from './policy-handbook-content';

import { pdf, Page, Text, View, Document, StyleSheet } from '@react-pdf/renderer';

import { fDate } from 'src/utils/format-time';

import { POLICY_GROUPS, POLICY_READING_ORDER, POLICY_HANDBOOK_TITLE } from './policy-handbook-content';

// ----------------------------------------------------------------------
// The Employee Policy Handbook as a downloadable PDF, built in the browser from the same text the
// handbook page shows (policy-handbook-content.ts), so the two never drift apart.
// Loaded lazily by PolicyHandbookDownloadButton, so @react-pdf only ships when someone downloads.

const PRIMARY = '#1C4F8C';
const TEXT = '#212B36';
const MUTED = '#637381';
const BORDER = '#DFE3E8';

const styles = StyleSheet.create({
  page: {
    fontSize: 10,
    lineHeight: 1.55,
    color: TEXT,
    fontFamily: 'Helvetica',
    padding: '48px 48px 64px 48px',
  },
  cover: { flex: 1, justifyContent: 'center' },
  coverKicker: { fontSize: 11, color: PRIMARY, fontFamily: 'Helvetica-Bold', letterSpacing: 1.5 },
  coverTitle: { fontSize: 30, fontFamily: 'Helvetica-Bold', lineHeight: 1.2, marginTop: 12 },
  coverMeta: { fontSize: 10, color: MUTED, marginTop: 16 },
  coverRule: { height: 4, width: 64, backgroundColor: PRIMARY, marginTop: 24 },
  signRow: { flexDirection: 'row', marginTop: 28 },
  signCol: { flex: 1, marginRight: 20 },
  signValue: { minHeight: 22, paddingBottom: 4, borderBottom: `1 solid ${TEXT}`, fontSize: 11 },
  signature: { fontFamily: 'Times-Italic', fontSize: 16 },
  signLabel: { fontSize: 8, color: MUTED, marginTop: 4 },
  h1: { fontSize: 18, fontFamily: 'Helvetica-Bold', marginBottom: 12 },
  partTitle: {
    fontSize: 9,
    color: MUTED,
    fontFamily: 'Helvetica-Bold',
    letterSpacing: 1,
    marginTop: 12,
    marginBottom: 4,
  },
  tocRow: { flexDirection: 'row', paddingVertical: 3, borderBottom: `1 solid ${BORDER}` },
  tocNum: { width: 28, color: PRIMARY, fontFamily: 'Helvetica-Bold' },
  sectionKicker: { fontSize: 8, color: MUTED, fontFamily: 'Helvetica-Bold', letterSpacing: 1 },
  sectionTitle: {
    fontSize: 16,
    fontFamily: 'Helvetica-Bold',
    marginTop: 2,
    marginBottom: 12,
    paddingBottom: 6,
    borderBottom: `2 solid ${PRIMARY}`,
  },
  subTitle: { fontSize: 12, fontFamily: 'Helvetica-Bold', marginTop: 14, marginBottom: 6 },
  subNum: { color: PRIMARY },
  heading: { fontSize: 11, fontFamily: 'Helvetica-Bold', marginTop: 8, marginBottom: 4 },
  p: { marginBottom: 6, color: '#454F5B' },
  bold: { fontFamily: 'Helvetica-Bold', color: TEXT },
  listItem: { flexDirection: 'row', marginBottom: 3, paddingLeft: 4 },
  bullet: { width: 12, color: PRIMARY },
  listText: { flex: 1 },
  highlight: {
    marginVertical: 6,
    padding: 10,
    borderLeft: `3 solid ${PRIMARY}`,
    backgroundColor: '#F1F5FB',
  },
  highlightTitle: { fontFamily: 'Helvetica-Bold', color: PRIMARY, marginBottom: 2 },
  footer: {
    position: 'absolute',
    // A fixed footer needs an explicit height: left to auto, react-pdf re-measures it on every page,
    // it grows without bound, and rendering crashes with "unsupported number".
    left: 48,
    right: 48,
    bottom: 28,
    height: 22,
    paddingTop: 8,
    fontSize: 8,
    color: MUTED,
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTop: `1 solid ${BORDER}`,
  },
});

// ----------------------------------------------------------------------

function Blocks({ blocks }: { blocks: PolicyBlock[] }) {
  return (
    <>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'heading':
            return (
              <Text key={i} style={styles.heading} minPresenceAhead={40}>
                {block.text}
              </Text>
            );
          case 'list':
            return (
              <View key={i} style={{ marginBottom: 6 }}>
                {block.items.map((item) => (
                  <View key={item} style={styles.listItem} wrap={false}>
                    <Text style={styles.bullet}>•</Text>
                    <Text style={styles.listText}>{item}</Text>
                  </View>
                ))}
              </View>
            );
          case 'terms':
            return (
              <View key={i} style={{ marginBottom: 6 }}>
                {block.items.map((item) => (
                  <View key={item.term} style={styles.listItem} wrap={false}>
                    <Text style={styles.bullet}>•</Text>
                    <Text style={styles.listText}>
                      <Text style={styles.bold}>{item.term}: </Text>
                      {item.text}
                    </Text>
                  </View>
                ))}
              </View>
            );
          case 'highlight':
            return (
              <View key={i} style={styles.highlight} wrap={false}>
                <Text style={styles.highlightTitle}>{block.title}</Text>
                <Text>{block.text}</Text>
              </View>
            );
          default:
            return (
              <Text key={i} style={styles.p}>
                {block.text}
              </Text>
            );
        }
      })}
    </>
  );
}

function Section({
  section,
  partTitle,
  breakBefore,
}: {
  section: PolicySection;
  partTitle?: string;
  /** Only the first topic starts a new page (after the contents); the rest follow straight on. */
  breakBefore?: boolean;
}) {
  return (
    <View break={breakBefore} style={breakBefore ? undefined : { marginTop: 20 }}>
      <Text style={styles.sectionKicker} minPresenceAhead={80}>
        {partTitle?.toUpperCase()}
      </Text>
      <Text style={styles.sectionTitle}>
        {section.number}. {section.title}
      </Text>
      <Blocks blocks={section.blocks} />
      {section.subsections?.map((sub) => (
        <View key={sub.id}>
          <Text style={styles.subTitle} minPresenceAhead={40}>
            <Text style={styles.subNum}>{sub.number} </Text>
            {sub.title}
          </Text>
          <Blocks blocks={sub.blocks} />
        </View>
      ))}
    </View>
  );
}

/**
 * The closing acknowledgement, after the last topic. Signed online → the typed signature and date
 * are printed; not yet signed → blank lines to sign by hand.
 */
function Acknowledgement({ signedBy, signedAt }: { signedBy?: string | null; signedAt?: string | null }) {
  const signed = !!signedAt;
  return (
    <View style={{ marginTop: 28 }} wrap={false}>
      <Text style={styles.sectionTitle}>Acknowledgement & Signature</Text>
      <Text style={styles.p}>
        I confirm that I have read and understood the {POLICY_HANDBOOK_TITLE} and agree to follow
        the policies in it. I will ask HR if anything is unclear.
      </Text>
      <View style={styles.signRow}>
        <View style={styles.signCol}>
          <Text style={styles.signValue}>{signed ? (signedBy ?? '') : ' '}</Text>
          <Text style={styles.signLabel}>Employee name</Text>
        </View>
        <View style={styles.signCol}>
          <Text style={[styles.signValue, styles.signature]}>{signed ? (signedBy ?? '') : ' '}</Text>
          <Text style={styles.signLabel}>Signature</Text>
        </View>
        <View style={[styles.signCol, { flex: 0.6 }]}>
          <Text style={styles.signValue}>{signed ? fDate(signedAt) : ' '}</Text>
          <Text style={styles.signLabel}>Date</Text>
        </View>
      </View>
      {signed && (
        <Text style={[styles.signLabel, { marginTop: 10 }]}>
          Signed electronically in the BNW portal.
        </Text>
      )}
    </View>
  );
}

// ----------------------------------------------------------------------

export type PolicyHandbookPdfProps = {
  version?: string;
  /** The reader's own acknowledgement, printed in the signature block at the end when they've signed. */
  signedBy?: string | null;
  signedAt?: string | null;
};

export function PolicyHandbookPdfDocument({ version, signedBy, signedAt }: PolicyHandbookPdfProps) {
  const sectionById = new Map(POLICY_READING_ORDER.map((s) => [s.id, s]));

  return (
    <Document title={POLICY_HANDBOOK_TITLE} author="BNW" subject="Employee Policy Handbook">
      <Page size="A4" style={styles.page}>
        {/* Cover */}
        <View style={styles.cover}>
          <Text style={styles.coverKicker}>BNW</Text>
          <Text style={styles.coverTitle}>{POLICY_HANDBOOK_TITLE}</Text>
          <View style={styles.coverRule} />
          <Text style={styles.coverMeta}>
            {version ? `Version ${version} · ` : ''}Downloaded {fDate(new Date())}
          </Text>
        </View>
      </Page>

      <Page size="A4" style={styles.page}>
        {/* Contents */}
        <Text style={styles.h1}>Contents</Text>
        {POLICY_GROUPS.map((group) => (
          <View key={group.id} wrap={false}>
            <Text style={styles.partTitle}>{group.title.toUpperCase()}</Text>
            {group.sectionIds.map((id) => {
              const section = sectionById.get(id);
              if (!section) return null;
              return (
                <View key={id} style={styles.tocRow}>
                  <Text style={styles.tocNum}>{section.number}.</Text>
                  <Text style={{ flex: 1 }}>{section.title}</Text>
                </View>
              );
            })}
          </View>
        ))}

        {/* Every topic, one straight after the other, in the same order as the handbook page. */}
        {POLICY_GROUPS.flatMap((group) => group.sectionIds)
          .map((id) => sectionById.get(id))
          .filter((section): section is PolicySection => !!section)
          .map((section, index) => (
            <Section
              key={section.id}
              section={section}
              partTitle={POLICY_GROUPS.find((g) => g.sectionIds.includes(section.id))?.title}
              breakBefore={index === 0}
            />
          ))}

        <Acknowledgement signedBy={signedBy} signedAt={signedAt} />

        <View style={styles.footer} fixed>
          <Text>{POLICY_HANDBOOK_TITLE}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

// ----------------------------------------------------------------------

/** Builds the PDF and hands it to the browser as a download. */
export async function downloadPolicyHandbookPdf(props: PolicyHandbookPdfProps) {
  const blob = await pdf(<PolicyHandbookPdfDocument {...props} />).toBlob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${POLICY_HANDBOOK_TITLE.replace(/\s+/g, '-')}${props.version ? `-v${props.version}` : ''}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
