/**
 * @dogpark/client: everything the social space's web client does that is not UI. Start
 * with `createSocialClient`.
 */

export { createSocialClient, type SocialClient, type SocialClientOptions } from './client.ts';
export type { Platform, LocationPermission, PickedFile, HttpRequest, HttpResponse, MultipartBody, CancelToken } from './platform.ts';
export { ApiClient, ApiClientError, isApiError, cancelSource, encodeQuery, type ClientErrorCode, type BlockedReason, type CallOptions, type JsonRouteKey, type UploadProgress } from './api.ts';
export { RealtimeHub, combine, switchOn, fanOut, peek, waitFor, loading, ready, type Loadable, type LoadStatus, type Paged, type ConnectionStatus } from './live.ts';
export { rebasePaths, rebasedRealtime } from './remote.ts';
export { Session, LOCATION_REFRESH_MS, type SessionState, type ConnectRealtime, type ShareLocationResult, type SessionOptions } from './session.ts';
export { People, personFrom, type Person, type PeopleMap } from './people.ts';
export { Profiles } from './profiles.ts';
export { NotifySettings, type ChatMute } from './notify-settings.ts';
export {
  Groups,
  MEMBER_LIST_HEAD,
  computeViewer,
  groupView,
  roleView,
  type GroupView,
  type RoleView,
  type MemberView,
  type GroupViewer,
  type GroupDetail,
  type MyGroup,
  type InviteView,
  type JoinRequestView,
} from './groups.ts';
export { MemberList, MEMBER_PAGE, type MemberListState } from './member-list.ts';
export { Feed, mergeHomeFeed, checkContent, checkPost, pollView, myVotes, upcoming, FEED_PAGE, type ContentView, type PostView, type PostInput, type PollView, type PollOptionView, type MyVotes, type CommentView, type FeedItem, type HomeFeed, type PostThread } from './feed.ts';
export { buildCommentTree, countComments, MAX_COMMENT_DEPTH, type CommentNode, type CommentLike } from './comments.ts';
export { Channels, groupChannels, unreadCount, CHANNEL_PAGE, type ChannelView, type ChannelGroup, type ChannelMessageView } from './channels.ts';
export { Events, eventView, checkEventInput, type EventView, type EventDetail, type RsvpView } from './events.ts';
export { Notifications, NOTIFICATION_PAGE, type NotificationView } from './notifications.ts';
export { Media, checkAttachment, type Upload, type UploadState } from './media.ts';
export { Composer, mentionQueryAt, insertMention } from './composer.ts';
export { Moderation, type ModerationQueue } from './moderation.ts';
export { Push } from './push.ts';
export { KeyManager, ChatError, type E2eeState, type ChatErrorCode } from './chat/keys.ts';
export {
  ChatEngine,
  previewOf,
  CHAT_PAGE,
  type ChatSummary,
  type ChatMessageView,
  type ChatMessageBody,
  type ChatMessages,
  type ChatMemberView,
  type ChatRole,
  type SendInput,
  type TitleStatus,
} from './chat/engine.ts';
export type { ChatCrypto, CryptoFailure, Identity, PublicIdentity, EpochContext } from './chat/crypto.ts';
export { createChatCrypto, type CryptoAdapterOptions } from './chat/crypto-adapter.ts';
export { parseMedia, parseEmbed, parseFacets, parseLocation } from './parse.ts';
