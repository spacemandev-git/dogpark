/** Callback bundles that several screens share, so each screen's props stay readable. */
import type { ReportReason } from '@dogpark/shared';

export interface PostActions {
  onedit: (uri: string, text: string) => void;
  ondelete: (uri: string) => void;
  onhide: (uri: string, hidden: boolean) => void;
  onreport: (groupDid: string, subject: string, report: { reason: ReportReason; text: string }) => void;
}
