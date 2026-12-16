/**
 * @dogpark/crypto: end-to-end encryption for the social space's 1:1 and group chats.
 *
 * Pure TypeScript on the audited @noble libraries (X25519, HKDF-SHA256, SHA-512, scrypt,
 * XChaCha20-Poly1305). No WebCrypto, Node, Bun or DOM API, so it runs unchanged in every
 * browser and in Bun. Randomness comes from `globalThis.crypto.getRandomValues` or a
 * source installed with `setRandomSource`; with neither, every key-generating call throws.
 *
 * SECURITY PROPERTIES AND LIMITS
 *
 * What the server (and anyone who obtains its database) cannot learn or do:
 *   - read message text, attachments, file names, link previews, reply references or group chat
 *     names: these are encrypted on the device under chat keys the server never sees;
 *   - read a chat key: each is sealed to a member's public key, authenticated by whoever sealed it,
 *     so the server can neither open one nor substitute a key of its own;
 *   - alter a message, or move one into another chat, another epoch, or under another sender's
 *     name: every ciphertext is authenticated and bound to its chat ID, epoch and sender DID;
 *   - learn exact message lengths: messages and titles are padded (Padmé, minimum 256 and 128 bytes).
 *
 * What the server does learn: who is in which chat and when membership changes; who sent each
 * message and when; approximate message sizes; attachment sizes (files are not padded); how often
 * people talk. It can also drop, delay, reorder or duplicate stored messages (a ciphertext can be
 * replayed within the same chat, epoch and sender), and it can refuse service.
 *
 * Limits, stated plainly:
 *   - No forward secrecy inside an epoch. One key protects every message of an epoch. Whoever
 *     obtains it (or a member's private key, which opens every epoch key sealed to that member)
 *     can read all of that epoch's messages, past and future. A new epoch starts only when
 *     membership changes.
 *   - No per-message signatures. Messages are authenticated with the shared chat key, so any
 *     member of a chat can forge a message that appears to come from another member. The server
 *     cannot, because it does not hold the key. The sender DID shown is the one the server
 *     recorded, and is trustworthy only as far as other members are.
 *   - Public keys are trusted on first use. The server publishes everyone's public key and could
 *     publish its own key in someone's place before a chat starts. Comparing safety numbers
 *     (`safetyNumber`) is the only check against that, and the app cannot do it for people.
 *   - The recovery passphrase is the only thing protecting the key backup the server stores.
 *     Anyone with the backup can guess passphrases offline at the cost of one scrypt run per guess
 *     (64 MiB, about 66 ms on a laptop by default). A short or guessable passphrase can be
 *     cracked; the strength rule (`checkPassphrase`) only refuses the worst ones.
 *   - The operator also serves the JavaScript that does all of this. Whoever runs the server can
 *     send a browser code that reads keys and messages as they are used, and nothing in this
 *     package can tell. These properties hold against the database and a server that only stores
 *     and relays; against an operator willing to change the app, they hold only as long as the app
 *     people run is the one published.
 *   - A device that is compromised (malware, a stolen unlocked phone) exposes everything on it.
 *     JavaScript cannot reliably erase secrets from memory (see `wipe`).
 *   - Removing a member stops them reading future epochs, but not what they already saw or saved.
 */

export { CryptoError, isCryptoError, type CryptoErrorCode } from './errors.ts';
export { setRandomSource, randomBytes, type RandomSource } from './random.ts';
export { toBase64url, fromBase64url, utf8Encode, utf8Decode, wipe } from './bytes.ts';
export {
  generateKeyPair,
  keyPairFromSecretKey,
  encodePublicKey,
  decodePublicKey,
  KEY_LENGTH,
  type KeyPair,
} from './keys.ts';
export {
  checkPassphrase,
  normalizePassphrase,
  PASSPHRASE_MIN_LENGTH,
  PASSPHRASE_MAX_LENGTH,
  type PassphraseCheck,
  type PassphraseStrength,
} from './passphrase.ts';
export {
  createKeyBackup,
  restoreKeyBackup,
  DEFAULT_SCRYPT_PARAMS,
  type BackupOptions,
  type ScryptParams,
} from './backup.ts';
export {
  generateChatKey,
  wrapChatKey,
  unwrapChatKey,
  wrapChatKeyForMembers,
  membersDigest,
  epochLink,
  sameBytes,
  dmChatId,
  DM_CHAT_PREFIX,
  CHAT_KEY_LENGTH,
  type ChatMember,
  type KeyBinding,
  type OpenedChatKey,
  type WrapContext,
} from './wrap.ts';
export {
  encryptMessage,
  decryptMessage,
  encryptTitle,
  decryptTitle,
  type EncryptedMessage,
  type MessageContext,
  type TitleContext,
} from './message.ts';
export { validateChatPayload, canonicalJson, chatFileOpening, PAYLOAD_MAX_BYTES } from './payload.ts';
export { encryptMedia, encryptMediaChunked, decryptMedia, MEDIA_CHUNK_SIZE, type EncryptedMedia, type MediaProgress } from './media.ts';
export { safetyNumber, type SafetyNumber } from './safety.ts';
