<!--
  New post, as a modal: which group, the text with @mentions, up to ten attachments with upload
  progress (and a "compressing" note while the server shrinks a big file), and a preview of the first
  link, or a poll (the text is its question, with 2 to 6 options; it closes 24 hours after posting).
  A group the person cannot post in now (its area, and their last location) is shown with the
  reason and a way to share or update their location.
-->
<script lang="ts">
  import { buildFacets, checkPollOptions, firstLink, LIMITS, type Embed, type MediaRef, type UserSummary } from '@dogpark/shared';
  import type { ComposeTarget, ContentDraft, PickedFile, Source, UploadProgress } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Button from '../../ui/Button.svelte';
  import Chip from '../../ui/Chip.svelte';
  import IconButton from '../../ui/IconButton.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import AttachmentTray from '../../components/AttachmentTray.svelte';
  import MentionSuggestions from '../../components/MentionSuggestions.svelte';
  import EmbedCard from '../../components/EmbedCard.svelte';
  import PostingNotice from '../../components/PostingNotice.svelte';
  import type { ShareLocationResult } from '@dogpark/client-core';
  import { chooseAttachments } from '../../components/attach.ts';
  import { activeMentionQuery, insertMention, liveMentions } from '../../lib/mentions.ts';
  import { addAttachments, attachmentsReady, type Attachment } from '../../lib/uploads.ts';
  import { formatCount } from '../../lib/format.ts';
  import { toast, toastError } from '../../ui/toast.ts';

  let {
    targets,
    groupDid = '',
    onretry,
    searchUsers,
    upload,
    previewLink,
    onpost,
    onclose,
    onsharelocation,
    onopensettings,
  }: {
    targets: Source<ComposeTarget[]>;
    /** Preselected group, when composing from a group's page. */
    groupDid?: string;
    onretry: () => void;
    searchUsers: (q: string, groupDid: string) => Promise<UserSummary[]>;
    upload: (file: PickedFile, groupDid: string, onProgress: (p: UploadProgress) => void) => Promise<MediaRef>;
    previewLink: (url: string) => Promise<Embed | null>;
    onpost: (groupDid: string, draft: ContentDraft, poll?: { options: string[] }) => Promise<void>;
    onclose: () => void;
    onsharelocation: () => Promise<ShareLocationResult>;
    onopensettings: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally -- the preselected group is only a starting point.
  let target = $state(groupDid);
  let text = $state('');
  let mentions = $state<{ handle: string; did: string }[]>([]);
  let suggestions = $state<UserSummary[]>([]);
  let attachments = $state<Attachment[]>([]);
  let embed = $state<Embed | null>(null);
  let dismissedLink = $state('');
  let posting = $state(false);
  let error = $state('');
  let linkTimer: ReturnType<typeof setTimeout> | undefined;
  let pollOn = $state(false);
  let nextKey = 0;
  const newOption = () => ({ key: nextKey++, text: '' });
  let options = $state([newOption(), newOption()]);

  const chosen = $derived($targets.status === 'ready' ? $targets.value.find((t) => t.group.did === target) : undefined);
  const blocked = $derived(chosen && !chosen.posting.allowed ? chosen.posting : null);
  const tooLong = $derived(text.length > LIMITS.postTextMax);
  const pollCheck = $derived(pollOn ? checkPollOptions(options.map((o) => o.text)) : null);
  // Empty options are just not filled in yet; only a real mistake is worth pointing out early.
  const pollError = $derived(pollCheck && 'error' in pollCheck && options.every((o) => o.text.trim()) ? pollCheck.error : '');
  const hasBody = $derived(pollOn ? text.trim().length > 0 && !!pollCheck && 'options' in pollCheck : text.trim().length > 0 || attachments.length > 0);
  const canPost = $derived(!!chosen && !blocked && !posting && !tooLong && hasBody && attachmentsReady(attachments));


  async function typed(value: string) {
    text = value;
    const link = firstLink(buildFacets(value));
    clearTimeout(linkTimer);
    if (!link) embed = null;
    else if (link !== embed?.url && link !== dismissedLink) {
      linkTimer = setTimeout(async () => {
        try {
          embed = await previewLink(link);
        } catch {
          embed = null;
        }
      }, 600);
    }
    const q = activeMentionQuery(value);
    if (q === null || !q || !target) {
      suggestions = [];
      return;
    }
    try {
      suggestions = await searchUsers(q, target);
    } catch {
      suggestions = [];
    }
  }

  function pickMention(p: UserSummary) {
    text = insertMention(text, p.handle);
    mentions = [...mentions, { handle: p.handle, did: p.did }];
    suggestions = [];
  }

  async function attach() {
    if (!target) {
      toast('Pick a group first, so the files are stored with it.');
      return;
    }
    try {
      const picked = await chooseAttachments(LIMITS.attachmentsPerItem - attachments.length);
      const { list, refused } = addAttachments(attachments, picked);
      attachments = list;
      for (const r of refused) toast(r, 'error');
      for (const a of list.filter((x) => !x.media && !x.error && x.progress.fraction === 0)) void start(a.key);
    } catch (e) {
      toastError(e);
    }
  }

  async function start(key: string) {
    const a = attachments.find((x) => x.key === key);
    if (!a) return;
    try {
      const media = await upload(a.file, target, (p) => (attachments = attachments.map((x) => (x.key === key ? { ...x, progress: p } : x))));
      attachments = attachments.map((x) => (x.key === key ? { ...x, media } : x));
    } catch (e) {
      attachments = attachments.map((x) => (x.key === key ? { ...x, error: e instanceof Error ? e.message : 'Upload failed.' } : x));
    }
  }

  async function post() {
    if (!canPost || !chosen) return;
    posting = true;
    error = '';
    try {
      const draft = { text: text.trim(), mentions: liveMentions(text, mentions), mediaIds: attachments.map((a) => a.media!.id), embed };
      await onpost(chosen.group.did, draft, pollOn ? { options: options.map((o) => o.text.trim()) } : undefined);
      onclose();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not post.';
    } finally {
      posting = false;
    }
  }
</script>

<Screen title="New post" lead="close" onlead={onclose}>
  <StateView state={$targets} skeleton="detail" {onretry}>
    {#snippet ready(list: ComposeTarget[])}
      {#if list.length === 0}
        <EmptyState icon="groups" title="Join a group to post" body="Posts belong to a group. Find one in the Groups tab, then come back." />
      {:else}
        <gridLayout rows="auto, *, auto">
          <scrollView row={0} orientation="horizontal" scrollBarIndicatorVisible={false}>
            <stackLayout orientation="horizontal" padding="0 12 8 12" accessibilityLabel="Post to group">
              {#each list as t (t.group.did)}
                <Chip text={t.group.name} icon={t.posting.allowed ? undefined : 'block'} on={target === t.group.did} marginRight={8} ontap={() => (target = t.group.did)} />
              {/each}
            </stackLayout>
          </scrollView>
          <scrollView row={1}>
            <stackLayout padding="0 16 16 16">
              {#if !target}
                <InlineError kind="info" text="Pick the group to post in." />
              {:else if blocked}
                <PostingNotice posting={blocked} {onsharelocation} {onopensettings} />
              {/if}
              <textView text={text} hint={pollOn ? 'Ask your question' : 'What is happening with you and your dog?'} class="field" minHeight={pollOn ? 96 : 160} marginTop={8} borderWidth={0}
                accessibilityLabel={pollOn ? 'Poll question' : 'Post text'} ontextChange={(e: { value: string }) => typed(e.value)} />
              <MentionSuggestions people={suggestions} onpick={pickMention} marginTop={6} />
              {#if tooLong}<InlineError text={`Posts can be up to ${formatCount(LIMITS.postTextMax)} characters.`} marginTop={6} />{/if}
              {#if pollOn}
                <stackLayout marginTop={12}>
                  <label text="Options" class="field-label soft" accessibilityHidden={true} />
                  {#each options as o, i (o.key)}
                    <gridLayout rows="auto" columns="*, auto" marginTop={i ? 8 : 4}>
                      <textField col={0} class="field" text={o.text} hint={`Option ${i + 1}`} maxLength={LIMITS.pollOptionMax} returnKeyType="next"
                        accessibilityLabel={`Option ${i + 1}`}
                        ontextChange={(e: { value: string }) => (options = options.map((x) => (x.key === o.key ? { ...x, text: e.value } : x)))} />
                      {#if options.length > LIMITS.pollOptionsMin}
                        <IconButton col={1} name="close" label={`Remove option ${i + 1}`} ontap={() => (options = options.filter((x) => x.key !== o.key))} />
                      {/if}
                    </gridLayout>
                  {/each}
                  {#if options.length < LIMITS.pollOptionsMax}
                    <Button text="Add option" variant="quiet" size="sm" horizontalAlignment="left" marginTop={8} ontap={() => (options = [...options, newOption()])} />
                  {/if}
                  {#if pollError}<InlineError text={pollError} marginTop={6} />{/if}
                  <label text="The poll closes 24 hours after you post it. Everyone sees how many votes each option has, but not who voted for what. A poll cannot be changed once it is posted."
                    class="caption soft" textWrap={true} marginTop={8} />
                </stackLayout>
              {/if}
              <AttachmentTray items={attachments} onremove={(k) => (attachments = attachments.filter((a) => a.key !== k))} marginTop={8} />
              {#if embed}
                <EmbedCard {embed} marginTop={8} onremove={() => { dismissedLink = embed?.url ?? ''; embed = null; }} />
              {/if}
              {#if error}<InlineError text={error} marginTop={8} />{/if}
            </stackLayout>
          </scrollView>
          <gridLayout rows="auto" row={2} columns="auto, auto, *, auto" class="composer">
            <IconButton col={0} name="attach" label="Attach photos, videos or files" disabled={attachments.length >= LIMITS.attachmentsPerItem} ontap={attach} />
            <IconButton col={1} name="poll" label={pollOn ? 'Remove the poll' : 'Make this a poll'} on={pollOn} ontap={() => (pollOn = !pollOn)} />
            <label col={2} text={`${attachments.length}/${LIMITS.attachmentsPerItem} attachments`} class="caption faint" verticalAlignment="middle" marginLeft={4} />
            <Button col={3} text="Post" busy={posting} disabled={!canPost} ontap={post} />
          </gridLayout>
        </gridLayout>
      {/if}
    {/snippet}
  </StateView>
</Screen>
