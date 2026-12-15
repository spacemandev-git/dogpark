/** The result the check-in scanner shows. */
export type ScanResult =
  | { kind: 'checkedIn'; name: string; did: string; avatarUrl: string; at: number }
  | { kind: 'already'; name: string; did: string; avatarUrl: string; firstAt: number }
  | { kind: 'invalid'; message: string };
