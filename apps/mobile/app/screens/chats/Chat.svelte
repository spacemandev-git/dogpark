<!--
  One encrypted chat: bubbles grouped by day and sender, an unread divider, replies, attachments
  (photos as their decrypted thumbnails, every file opened on tap), deleted and unreadable messages, and messages still sending or failed with
  retry and discard. The header opens the members (and, for a DM, the safety number).
-->
<script lang="ts">
  import { Dialogs, type ScrollView } from '@nativescript/core';
  import { LIMITS, type EncryptedMediaRef } from '@dogpark/shared';
  import type { ChatMessageView } from '@dogpark/client-core';
  import type { ChatData, ContentDraft, PickedFile, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import RichText from '../../ui/RichText.svelte';
  import DayDivider from '../../components/DayDivider.svelte';
  import ChatAttachment from '../../components/ChatAttachment.svelte';
  import MessageComposer from '../../components/MessageComposer.svelte';
  import { groupMessages } from '../../lib/rows.ts';
  import { clockTime, dayLabel } from '../../lib/format.ts';
  import { nativeRef } from '../../ui/native-ref.ts';
  import { toastError } from '../../ui/toast.ts';

  let {
    source,
    onretry,
    onsend,
    onsendfiles,
    onretrymessage,
    ondiscard,
    ondelete,
    onattachment,
    thumbnail,
    onread,
    onmembers,
    onunlock,
    onsetup,
    onlink,
    onperson,
    onacceptkey,
    onsafetywith,
  }: {
    source: Source<ChatData>;
    onretry: () => void;
    onsend: (draft: ContentDraft, replyTo: number | null) => Promise<void>;
    onsendfiles: (files: PickedFile[], text: string, replyTo: number | null) => Promise<void>;
    onretrymessage: (clientId: string) => Promise<void>;
    ondiscard: (clientId: string) => void;
    ondelete: (seq: number) => Promise<void>;
    onattachment: (ref: EncryptedMediaRef) => Promise<void>;
    /** The decrypted thumbnail of a photo as a local file, or null when it has none. */
    thumbnail: (ref: EncryptedMediaRef) => Promise<string | null>;
    onread: (seq: number) => void;
    onmembers: () => void;
    onunlock: () => void;
    onsetup: () => void;
    onlink: (url: string) => void;
    onperson: (did: string) => void;
    /** Trusts a member's new encryption key; client-core then re-keys the chats shared with them. */
    onacceptkey: (did: string, publicKey: string) => Promise<void>;
    /** Opens the safety number with one person. */
    onsafetywith: (did: string) => void;
  } = $props();

  let accepting = $state('');

  async function acceptKey(did: string, publicKey: string) {
    accepting = did;
    try {
      await onacceptkey(did, publicKey);
    } catch (e) {
      toastError(e);
    } finally {
      accepting = '';
    }
  }

  let replyTo = $state<ChatMessageView | null>(null);
  let opening = $state('');
  let scroller: ScrollView | undefined;
  let positioned = false;
  let openedAtSeq = $state<number | null>(null);
  let markedSeq = 0;
  let shownCount = 0;

  type Bubble = { seq: number; authorDid: string; createdAt: number; m: ChatMessageView };

  /** Messages still sending have no sequence number yet; they sort after everything sent. */
  function bubbles(messages: ChatMessageView[]): Bubble[] {
    const top = messages.reduce((n, m) => Math.max(n, m.seq ?? 0), 0);
    let extra = 0;
    return messages.map((m) => ({ seq: m.seq ?? top + ++extra, authorDid: m.sender.did, createdAt: m.createdAt, m }));
  }

  const newestSeq = (d: ChatData) => d.messages.reduce((n, m) => Math.max(n, m.seq ?? 0), 0);

  $effect(() => {
    if ($source.status !== 'ready' || positioned || $source.value.e2ee.status !== 'ready') return;
    positioned = true;
    openedAtSeq = $source.value.chat.lastReadSeq;
    shownCount = $source.value.messages.length;
    setTimeout(() => scroller?.scrollToVerticalOffset(scroller.scrollableHeight, false), 50);
  });

  // While the chat is open, what arrives has been seen.
  $effect(() => {
    if ($source.status !== 'ready' || $source.value.e2ee.status !== 'ready') return;
    const d = $source.value;
    const newest = newestSeq(d);
    if (newest > d.chat.lastReadSeq && newest > markedSeq) {
      markedSeq = newest;
      onread(newest);
    }
  });

  $effect(() => {
    if ($source.status !== 'ready' || !positioned) return;
    const count = $source.value.messages.length;
    const grew = count > shownCount;
    shownCount = count;
    if (!grew || !scroller) return;
    if (scroller.scrollableHeight - scroller.verticalOffset < 400) setTimeout(() => scroller?.scrollToVerticalOffset(scroller.scrollableHeight, true), 50);
  });

  function textOf(m: ChatMessageView): string {
    if (m.body.kind !== 'message') return '';
    const files = m.body.payload.media?.length ?? 0;
    return m.body.payload.text || (files ? `${files === 1 ? 'An attachment' : `${files} attachments`}` : '');
  }

  function unreadable(m: ChatMessageView): string {
    if (m.body.kind !== 'undecryptable') return '';
    switch (m.body.reason) {
      case 'locked':
        return 'Unlock encrypted chat on this phone to read this message.';
      case 'noKey':
        return 'This message was sent while you were not in the chat, so it cannot be read here.';
      case 'corrupt':
        return 'This phone could not decrypt or verify this message, so it is not shown. It may have been changed on the way.';
    }
  }

  async function longPress(m: ChatMessageView) {
    if (m.delivery !== 'sent' || m.body.kind !== 'message' || m.seq === null) return;
    const actions = m.isMine ? ['Reply', 'Delete for everyone'] : ['Reply'];
    const choice = await Dialogs.action({ title: 'Message', cancelButtonText: 'Cancel', actions });
    if (choice === 'Reply') replyTo = m;
    if (choice === 'Delete for everyone') {
      const ok = await Dialogs.confirm({ title: 'Delete this message?', message: 'It is removed for everyone in the chat.', okButtonText: 'Delete', cancelButtonText: 'Cancel' });
      if (ok) await ondelete(m.seq).catch(toastError);
    }
  }

  async function open(ref: EncryptedMediaRef) {
    if (opening) return;
    opening = ref.id;
    try {
      await onattachment(ref);
    } catch (e) {
      toastError(e);
    } finally {
      opening = '';
    }
  }

  /** The name shown above their messages, which the message carries even after they leave the chat. */
  function nameOf(sender: { displayName: string; handle: string }): string {
    return sender.displayName || sender.handle;
  }
</script>

<Screen title={$source.status === 'ready' ? $source.value.chat.title : 'Chat'} subtitle="End-to-end encrypted" actions={[{ icon: 'info', label: 'Chat details', ontap: onmembers }]}>
  <StateView state={$source} skeleton="chat" {onretry}>
    {#snippet ready(d: ChatData)}
      {#if d.e2ee.status === 'locked'}
        <EmptyState icon="lock" title="This chat is locked on this phone"
          body={d.e2ee.hasBackup ? 'Enter your recovery passphrase to read and send messages.' : 'This phone does not have your chat key and there is no backup to restore it from.'}>
          <Button text={d.e2ee.hasBackup ? 'Unlock' : 'Start over with a new key'} ontap={onunlock} />
        </EmptyState>
      {:else if d.e2ee.status === 'needsSetup'}
        <EmptyState icon="lock" title="Set up encrypted chat first" body="Encrypted chat needs a recovery passphrase before you can use it.">
          <Button text="Set up" ontap={onsetup} />
        </EmptyState>
      {:else}
        {@const bySeq = new Map(d.messages.filter((m) => m.seq !== null).map((m) => [m.seq!, m]))}
        <gridLayout rows="auto, *, auto">
          {#if d.chat.changedKeys.length}
            <!-- Someone's published key is not the one this phone first saw: it could be a new phone, or someone in the middle. -->
            <stackLayout row={0}>
              {#each d.chat.changedKeys as p (p.did)}
                {@const name = p.displayName || p.handle}
                <stackLayout class="alert alert-warn" margin="8 12 0 12">
                  <label text={`${name}’s encryption key changed. Compare safety numbers before you accept it.`} textWrap={true} />
                  <gridLayout columns="*, *" rows="auto" marginTop={8}>
                    <Button col={0} text="Compare" size="sm" variant="soft" marginRight={4} ontap={() => onsafetywith(p.did)} />
                    <Button col={1} text="Accept" size="sm" variant="quiet" marginLeft={4} busy={accepting === p.did} disabled={!!accepting} ontap={() => acceptKey(p.did, p.e2eePublicKey)} />
                  </gridLayout>
                </stackLayout>
              {/each}
            </stackLayout>
          {/if}
          {#if d.messages.length === 0}
            <EmptyState row={1} icon="lock" title="Say hello" body="Messages here are encrypted on your phone. Only the people in this chat can read them." />
          {:else}
            <scrollView row={1} {@attach nativeRef<ScrollView>((v) => (scroller = v))}>
              <stackLayout padding="8 12 12 12">
                {#if d.pager.hasMore}
                  <Button text="Load older messages" variant="quiet" size="sm" horizontalAlignment="center" busy={d.pager.loadingMore} disabled={d.pager.loadingMore} ontap={d.pager.more} marginBottom={8} />
                {/if}
                {#each groupMessages(bubbles(d.messages), openedAtSeq ?? d.chat.lastReadSeq, (ms) => dayLabel(ms), d.messages.find((m) => m.isMine)?.sender.did) as block (block.key)}
                  {#if block.kind === 'day'}
                    <DayDivider label={block.label} />
                  {:else if block.kind === 'unread'}
                    <DayDivider label="New messages" unread={true} />
                  {:else}
                    {@const first = block.messages[0]!.m}
                    {@const mine = first.isMine}
                    <gridLayout rows="auto" columns={mine ? '*, auto' : 'auto, *'} marginTop={8}>
                      {#if !mine && d.chat.kind === 'group'}
                        <Avatar col={0} name={first.sender.displayName || first.sender.handle} id={block.authorDid} src={first.sender.avatarUrl} size={28} verticalAlignment="bottom" marginRight={6} ontap={() => onperson(block.authorDid)} />
                      {/if}
                      <stackLayout col={1} horizontalAlignment={mine ? 'right' : 'left'}>
                        {#if !mine && d.chat.kind === 'group'}<label text={first.sender.displayName || first.sender.handle} class="caption soft" marginLeft={8} />{/if}
                        {#each block.messages as b (b.m.key)}
                          {@const m = b.m}
                          {@const quoted = m.body.kind === 'message' && m.body.payload.replyTo ? bySeq.get(m.body.payload.replyTo) : undefined}
                          <!-- With files it is not one accessible element: on iOS that hides their Open buttons from VoiceOver. -->
                          <stackLayout class="bubble {mine ? 'mine' : 'theirs'}" marginTop={2} horizontalAlignment={mine ? 'right' : 'left'} maxWidth={300}
                            opacity={m.delivery === 'sending' ? 0.7 : 1}
                            onlongPress={() => void longPress(m)}
                            accessible={!(m.body.kind === 'message' && m.body.payload.media?.length)}
                            accessibilityLabel={m.body.kind === 'message' ? `${mine ? 'You' : nameOf(m.sender)}: ${textOf(m)}, ${clockTime(m.createdAt)}` : m.body.kind === 'deleted' ? 'Deleted message' : 'A message this phone cannot read'}
                            accessibilityHint="Double tap and hold for reply and delete">
                            {#if quoted && quoted.body.kind === 'message'}
                              <label text={textOf(quoted)} class="reply-quote caption" maxLines={2} marginBottom={4} />
                            {/if}
                            {#if m.body.kind === 'deleted'}
                              <label text="Message deleted" class="caption faint" fontStyle="italic" />
                            {:else if m.body.kind === 'pending'}
                              <label text="Decrypting…" class="caption faint" />
                            {:else if m.body.kind === 'undecryptable'}
                              <label text={unreadable(m)} class="caption faint" textWrap={true} />
                            {:else}
                              {#if m.body.payload.text}
                                <RichText text={m.body.payload.text} facets={m.body.payload.facets ?? []} {onlink} class={mine ? 'tint-ink' : 'ink'} />
                              {/if}
                              {#each m.body.payload.media ?? [] as ref (ref.id)}
                                <ChatAttachment {ref} owner={mine ? 'Your' : `${nameOf(m.sender)}’s`} sent={m.delivery === 'sent'} opening={opening === ref.id}
                                  {thumbnail} onopen={() => void open(ref)} horizontalAlignment={mine ? 'right' : 'left'} />
                              {/each}
                            {/if}
                            {#if m.delivery === 'sending'}
                              <label text={m.progress !== null && m.progress < 1 ? `Sending… ${Math.round(m.progress * 100)}%` : 'Sending…'} class="caption faint" fontSize={10} horizontalAlignment="right" marginTop={2} />
                            {:else if m.delivery === 'failed'}
                              <label text={m.error ?? 'Not sent.'} class="caption danger" textWrap={true} marginTop={4} />
                              <stackLayout orientation="horizontal" horizontalAlignment="right" marginTop={4}>
                                <Button text="Retry" size="sm" variant="soft" ontap={() => m.clientId && onretrymessage(m.clientId).catch(toastError)} />
                                <Button text="Discard" size="sm" variant="quiet" marginLeft={6} ontap={() => m.clientId && ondiscard(m.clientId)} />
                              </stackLayout>
                            {:else}
                              <label text={clockTime(m.createdAt)} class="caption faint" fontSize={10} horizontalAlignment="right" marginTop={2} />
                            {/if}
                          </stackLayout>
                        {/each}
                      </stackLayout>
                    </gridLayout>
                  {/if}
                {/each}
              </stackLayout>
            </scrollView>
          {/if}
          <MessageComposer row={2} placeholder="Encrypted message" encrypted={true} maxLength={LIMITS.messageTextMax}
            replyTo={replyTo ? { name: replyTo.isMine ? 'yourself' : nameOf(replyTo.sender), text: textOf(replyTo) } : null}
            oncancelreply={() => (replyTo = null)}
            onsendfiles={async (files, text) => { await onsendfiles(files, text, replyTo?.seq ?? null); replyTo = null; }}
            onsend={async (draft) => { await onsend(draft, replyTo?.seq ?? null); replyTo = null; }} />
        </gridLayout>
      {/if}
    {/snippet}
  </StateView>
</Screen>
