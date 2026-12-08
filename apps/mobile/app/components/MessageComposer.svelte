<!--
  The composer docked under a conversation or a post: reply-to banner, @mention suggestions,
  attachments with upload progress, a growing text box and a send button.
-->
<script lang="ts">
  import { LIMITS, type MediaRef, type UserSummary } from '@dogpark/shared';
  import type { ContentDraft, PickedFile, UploadProgress } from '../data/types.ts';
  import { activeMentionQuery, insertMention, liveMentions } from '../lib/mentions.ts';
  import { addAttachments, attachmentsReady, type Attachment } from '../lib/uploads.ts';
  import { chooseAttachments } from './attach.ts';
  import AttachmentTray from './AttachmentTray.svelte';
  import MentionSuggestions from './MentionSuggestions.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Icon from '../ui/Icon.svelte';
  import { toast, toastError } from '../ui/toast.ts';

  let {
    placeholder = 'Write a message',
    replyTo = null,
    oncancelreply,
    encrypted = false,
    maxLength = LIMITS.messageTextMax,
    disabledReason = '',
    searchUsers,
    upload,
    onsend,
    onsendfiles,
    ...rest
  }: {
    placeholder?: string;
    replyTo?: { name: string; text: string } | null;
    oncancelreply?: () => void;
    encrypted?: boolean;
    maxLength?: number;
    /** When set, the composer is replaced by this explanation (not a member, a locked chat). */
    disabledReason?: string;
    searchUsers?: (q: string) => Promise<UserSummary[]>;
    upload?: (file: PickedFile, onProgress: (p: UploadProgress) => void) => Promise<MediaRef>;
    onsend: (draft: ContentDraft) => Promise<void>;
    /** Encrypted chats: files stay on the phone and are encrypted and sent with the message. */
    onsendfiles?: (files: PickedFile[], text: string) => Promise<void>;
    [key: string]: unknown;
  } = $props();

  let text = $state('');
  let mentions = $state<{ handle: string; did: string }[]>([]);
  let suggestions = $state<UserSummary[]>([]);
  let attachments = $state<Attachment[]>([]);
  let sending = $state(false);

  const canSend = $derived(!sending && (text.trim().length > 0 || attachments.length > 0) && attachmentsReady(attachments) && text.length <= maxLength);

  async function typed(value: string) {
    text = value;
    const q = activeMentionQuery(value);
    if (q === null || !searchUsers || q.length < 1) {
      suggestions = [];
      return;
    }
    try {
      suggestions = await searchUsers(q);
    } catch {
      suggestions = [];
    }
  }

  function pick(p: UserSummary) {
    text = insertMention(text, p.handle);
    mentions = [...mentions, { handle: p.handle, did: p.did }];
    suggestions = [];
  }

  async function attach() {
    if (!upload && !onsendfiles) return;
    try {
      const picked = await chooseAttachments(LIMITS.attachmentsPerItem - attachments.length);
      const { list, refused } = addAttachments(attachments, picked, encrypted, !!onsendfiles);
      attachments = list;
      for (const r of refused) toast(r, 'error');
      for (const a of list.filter((x) => !x.local && !x.media && !x.error && x.progress.fraction === 0)) void start(a.key);
    } catch (e) {
      toastError(e);
    }
  }

  async function start(key: string) {
    const a = attachments.find((x) => x.key === key);
    if (!a || !upload) return;
    try {
      const media = await upload(a.file, (p) => (attachments = attachments.map((x) => (x.key === key ? { ...x, progress: p } : x))));
      attachments = attachments.map((x) => (x.key === key ? { ...x, media } : x));
    } catch (e) {
      attachments = attachments.map((x) => (x.key === key ? { ...x, error: e instanceof Error ? e.message : 'Upload failed.' } : x));
    }
  }

  async function send() {
    if (!canSend) return;
    sending = true;
    const live = liveMentions(text, mentions);
    try {
      if (onsendfiles && attachments.length) await onsendfiles(attachments.map((a) => a.file), text.trim());
      else await onsend({ text: text.trim(), mentions: live, mediaIds: attachments.map((a) => a.media!.id), embed: null });
      text = '';
      mentions = [];
      attachments = [];
    } catch (e) {
      toastError(e);
    } finally {
      sending = false;
    }
  }
</script>

<stackLayout {...rest} class="composer">
  {#if disabledReason}
    <gridLayout rows="auto" columns="auto, *" padding={8} accessible={true} accessibilityLabel={disabledReason}>
      <Icon col={0} name={encrypted ? 'lock' : 'info'} size={20} class="soft" />
      <label col={1} text={disabledReason} class="caption soft" textWrap={true} marginLeft={8} verticalAlignment="middle" />
    </gridLayout>
  {:else}
    <MentionSuggestions people={suggestions} onpick={pick} marginBottom={6} />
    {#if replyTo}
      <gridLayout rows="auto" columns="*, auto" class="reply-quote" marginBottom={6}>
        <stackLayout col={0}>
          <label text={`Replying to ${replyTo.name}`} class="caption brand w-bold" />
          <label text={replyTo.text} class="caption soft" maxLines={1} />
        </stackLayout>
        <IconButton col={1} name="close" label="Cancel reply" ontap={() => oncancelreply?.()} />
      </gridLayout>
    {/if}
    <AttachmentTray items={attachments} onremove={(k) => (attachments = attachments.filter((a) => a.key !== k))} marginBottom={6} />
    <gridLayout rows="auto" columns="auto, *, auto">
      {#if upload || onsendfiles}
        <IconButton col={0} name="attach" label="Attach a photo or file" ontap={attach} verticalAlignment="bottom" />
      {/if}
      <textView
        col={1}
        class="field"
        minHeight={44}
        maxHeight={140}
        padding="10 14"
        borderRadius={22}
        text={text}
        hint={placeholder}
        accessibilityLabel={placeholder}
        ontextChange={(e: { value: string }) => typed(e.value)}
      />
      <IconButton col={2} name="send" label="Send" on={canSend} disabled={!canSend} ontap={send} verticalAlignment="bottom" />
    </gridLayout>
    {#if encrypted}
      <label text="End-to-end encrypted" class="caption faint center" marginTop={4} />
    {/if}
  {/if}
</stackLayout>
