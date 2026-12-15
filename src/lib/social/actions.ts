/** Callback bundles that several screens share, so each screen's props stay readable. */
import type { ReportReason } from '@dogpark/shared';

export interface PostActions {
  onedit: (uri: string, text: string) => void;
  ondelete: (uri: string) => void;
  onhide: (uri: string, hidden: boolean) => void;
  onreport: (groupDid: string, subject: string, report: { reason: ReportReason; text: string }) => void;
  /**
   * Votes for an option of a post's poll, changes the vote, or with null takes it back. Answers
   * false when it failed (after telling the person why).
   */
  onvote: (uri: string, option: number | null) => Promise<boolean> | boolean | void;
}
