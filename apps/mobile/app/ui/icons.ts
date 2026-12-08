/** Material Icons Round code points (app/fonts/MaterialIconsRound-Regular.otf), by name. */

const CODEPOINTS = {
  add: 0xe145, admin: 0xef3d, back: 0xe5c4, attach: 0xe226, badge: 0xea67, block: 0xe14b, calendar: 0xebcc,
  campaign: 0xef49, cancel: 0xe5c9, celebration: 0xea65, chat: 0xe0b7, chatBubble: 0xe0ca, check: 0xe5ca,
  checkCircle: 0xe86c, chevronRight: 0xe5cc, close: 0xe5cd, comment: 0xe0b9, darkMode: 0xe51c, delete: 0xe872,
  description: 0xe873, doneAll: 0xe877, edit: 0xe3c9, error: 0xe000, event: 0xe878, expandMore: 0xe5cf,
  flag: 0xe153, forum: 0xe0bf, gavel: 0xe90e, groupAdd: 0xe7f0, groups: 0xf233, help: 0xe887, history: 0xe889,
  home: 0xe88a, howToReg: 0xe174, image: 0xe3f4, info: 0xe88e, file: 0xe24d, key: 0xe73c, lightMode: 0xe518,
  link: 0xe157, location: 0xe0c8, lock: 0xe897, lockOpen: 0xe898, logout: 0xe9ba, mail: 0xe158,
  manageAccounts: 0xf02e, moreHoriz: 0xeae1, myLocation: 0xe55c, remove: 0xe15b, moreVert: 0xe5d4, notifications: 0xe7f4, openInNew: 0xe89e,
  person: 0xe7fd, personAdd: 0xe7fe, pets: 0xe91d, camera: 0xe412, photos: 0xe413, place: 0xe55f, play: 0xe037,
  public: 0xe80b, qr: 0xe00a, qrScan: 0xf206, refresh: 0xe5d5, reply: 0xe15e, report: 0xe160, schedule: 0xe8b5,
  search: 0xe8b6, security: 0xe32a, send: 0xe163, settings: 0xe8b8, share: 0xe80d, shield: 0xe9e0,
  poll: 0xe801, phone: 0xe32c, tag: 0xe9ef, tune: 0xe429, verified: 0xe8e8, hidden: 0xe8f5, warning: 0xe002,
} as const;

export type IconName = keyof typeof CODEPOINTS;

export function glyph(name: IconName): string {
  return String.fromCodePoint(CODEPOINTS[name]);
}
