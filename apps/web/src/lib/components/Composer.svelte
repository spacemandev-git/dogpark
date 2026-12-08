<!--
  The composer for posts, comments and channel or chat messages: text with @mention autocomplete,
  links (turned into a preview by the parent through `onlink`), and up to ten attachments. It checks
  files with `planUpload` (or `planEncryptedUpload`) before handing them over, and shows why
  instead of the editor when the person may not write here (a group's area). A new group post can
  be a poll (`allowPoll`): the text is then the question, and 2 to 6 options go under it.
-->
<script lang="ts">
  import {
    ACCEPTED_MIMES,
    LIMITS,
    POLL_DURATION_MS,
    buildFacets,
    checkPollOptions,
    firstLink,
    planEncryptedUpload,
    planUpload,
    type Embed,
    type UserSummary,
  } from '@dogpark/shared';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Icon from '../icons/Icon.svelte';
  import AttachmentTray from './AttachmentTray.svelte';
  import EmbedCard from './EmbedCard.svelte';
  import PostingGate from './PostingGate.svelte';
  import type { ComposerSubmit, Posting, Upload } from '../types.ts';

  interface Props {
    label: string;
    placeholder?: string;
    submitLabel?: string;
    variant?: 'card' | 'inline' | 'chat';
    value?: string;
    maxLength?: number;
    uploads?: readonly Upload[];
    embed?: Embed | null;
    mentionResults?: readonly UserSummary[];
    /** When this person may not write here (a group's area), which replaces the editor. */
    posting?: Posting | null;
    replyingTo?: { name: string; excerpt: string } | null;
    submitting?: boolean;
    error?: string | null;
    encrypted?: boolean;
    autofocus?: boolean;
    /** Offer to make this a poll. Only for new group posts. */
    allowPoll?: boolean;
    /** The poll's options as typed, or null when this is not a poll. Bound so the parent can clear it after sending. */
    poll?: string[] | null;
    onsubmit: (draft: ComposerSubmit) => void;
    onattach?: (files: File[]) => void;
    onremoveupload?: (localId: string) => void;
    onmentionquery?: (query: string) => void;
    onlink?: (url: string | null) => void;
    onremoveembed?: () => void;
    oncancelreply?: () => void;
  }

  let {
    label,
    placeholder = 'Write something…',
    submitLabel = 'Post',
    variant = 'card',
    value = $bindable(''),
    maxLength = LIMITS.postTextMax,
    uploads = [],
    embed = null,
    mentionResults = [],
    posting = null,
    replyingTo = null,
    submitting = false,
    error = null,
    encrypted = false,
    autofocus = false,
    allowPoll = false,
    poll = $bindable(null),
    onsubmit,
    onattach,
    onremoveupload,
    onmentionquery,
    onlink,
    onremoveembed,
    oncancelreply,
  }: Props = $props();

  const uid = $props.id();
  let textarea: HTMLTextAreaElement | undefined = $state();
  let fileInput: HTMLInputElement | undefined = $state();
  let mentionQuery = $state<string | null>(null);
  let activeIndex = $state(0);
  let resolved = $state<{ handle: string; did: string }[]>([]);
  let rejections = $state<string[]>([]);
  let lastLink: string | null = null;

  const suggestions = $derived.by(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return mentionResults
      .filter((u) => u.handle.toLowerCase().includes(q) || u.displayName.toLowerCase().includes(q))
      .slice(0, 6);
  });
  const busy = $derived(uploads.some((u) => u.status === 'uploading' || u.status === 'compressing'));
  const polling = $derived(allowPoll && poll !== null);
  const pollCheck = $derived(polling ? checkPollOptions(poll) : null);
  // Shown only once every option has text, so an unfinished poll is not scolded.
  const pollProblem = $derived(pollCheck && 'error' in pollCheck && poll!.every((o) => o.trim()) ? pollCheck.error : null);
  const hasBody = $derived(polling ? value.trim().length > 0 && !!pollCheck && 'options' in pollCheck : value.trim().length > 0 || uploads.some((u) => u.status === 'ready'));
  const canSend = $derived(!submitting && !busy && hasBody && value.length <= maxLength);
  const pollHours = POLL_DURATION_MS / 3_600_000;

  function togglePoll() {
    poll = poll === null ? ['', ''] : null;
  }

  function addOption() {
    if (poll && poll.length < LIMITS.pollOptionsMax) {
      poll = [...poll, ''];
      const index = poll.length - 1;
      requestAnimationFrame(() => document.getElementById(`${uid}-opt-${index}`)?.focus());
    }
  }

  function removeOption(index: number) {
    if (poll && poll.length > LIMITS.pollOptionsMin) poll = poll.filter((_, i) => i !== index);
  }

  $effect(() => {
    const link = firstLink(buildFacets(value));
    if (link !== lastLink) {
      lastLink = link;
      onlink?.(link);
    }
  });

  $effect(() => {
    if (autofocus) textarea?.focus();
  });

  function readMentionQuery() {
    if (!textarea) return;
    const before = value.slice(0, textarea.selectionStart);
    const match = /(?:^|[\s(])@([a-zA-Z0-9.-]{0,64})$/.exec(before);
    const next = match ? match[1]! : null;
    if (next !== mentionQuery) {
      mentionQuery = next;
      activeIndex = 0;
      if (next !== null) onmentionquery?.(next);
    }
  }

  function chooseMention(user: UserSummary) {
    if (!textarea) return;
    const caret = textarea.selectionStart;
    const before = value.slice(0, caret).replace(/@([a-zA-Z0-9.-]{0,64})$/, `@${user.handle} `);
    value = before + value.slice(caret);
    resolved = [...resolved.filter((m) => m.handle !== user.handle), { handle: user.handle, did: user.did }];
    mentionQuery = null;
    const pos = before.length;
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(pos, pos);
    });
  }

  function onkeydown(event: KeyboardEvent) {
    if (suggestions.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        activeIndex = (activeIndex + delta + suggestions.length) % suggestions.length;
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        chooseMention(suggestions[activeIndex]!);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        mentionQuery = null;
        return;
      }
    }
    const sendKey = variant === 'chat' ? event.key === 'Enter' && !event.shiftKey : event.key === 'Enter' && (event.metaKey || event.ctrlKey);
    if (sendKey) {
      event.preventDefault();
      submit();
    }
  }

  function submit() {
    if (!canSend) return;
    const text = value.trim();
    const draft: ComposerSubmit = {
      text,
      mentions: resolved.filter((m) => text.toLowerCase().includes(`@${m.handle.toLowerCase()}`)),
      mediaIds: uploads.filter((u) => u.status === 'ready' && u.mediaId).map((u) => u.mediaId!),
    };
    if (pollCheck && 'options' in pollCheck) draft.poll = { options: pollCheck.options };
    onsubmit(draft);
  }

  function pickFiles(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    const room = LIMITS.attachmentsPerItem - uploads.length;
    const problems: string[] = [];
    const accepted: File[] = [];
    for (const file of files) {
      if (accepted.length >= room) {
        problems.push(`${file.name}: you can attach up to ${LIMITS.attachmentsPerItem} files.`);
        continue;
      }
      const plan = (encrypted ? planEncryptedUpload : planUpload)(file.type, file.size);
      if (plan.action === 'reject') problems.push(`${file.name}: ${plan.reason}`);
      else accepted.push(file);
    }
    rejections = problems;
    if (accepted.length) onattach?.(accepted);
  }
</script>

{#if posting && !posting.allowed}
  <div class={['composer', variant]}>
    <PostingGate {posting} />
  </div>
{:else}
  <form
    class={['composer', variant]}
    aria-label={label}
    onsubmit={(e) => {
      e.preventDefault();
      submit();
    }}
  >
    {#if replyingTo}
      <div class="reply">
        <Icon name="reply" size={18} />
        <span class="reply-text">Replying to <strong>{replyingTo.name}</strong>: {replyingTo.excerpt}</span>
        <IconButton icon="close" label="Cancel reply" size={36} onclick={oncancelreply} />
      </div>
    {/if}
    <div class="editor">
      <label for="{uid}-text" class="visually-hidden">{label}</label>
      <textarea
        id="{uid}-text"
        bind:this={textarea}
        bind:value
        placeholder={polling ? 'Ask a question…' : placeholder}
        rows={variant === 'card' ? 3 : 1}
        maxlength={maxLength}
        role="combobox"
        aria-expanded={suggestions.length > 0}
        aria-controls="{uid}-mentions"
        aria-autocomplete="list"
        aria-activedescendant={suggestions.length ? `${uid}-m-${activeIndex}` : undefined}
        aria-describedby="{uid}-help"
        oninput={readMentionQuery}
        onclick={readMentionQuery}
        onkeyup={(e) => (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && readMentionQuery()}
        {onkeydown}
        onblur={() => setTimeout(() => (mentionQuery = null), 150)}
      ></textarea>
      <p id="{uid}-help" class="visually-hidden">
        {encrypted ? '' : 'Type @ to mention someone.'} {variant === 'chat' ? 'Press Enter to send, Shift and Enter for a new line.' : 'Press Control and Enter to send.'}
      </p>
      {#if suggestions.length}
        <ul class="mentions" id="{uid}-mentions" role="listbox" aria-label="People to mention">
          {#each suggestions as user, i (user.did)}
            <li
              id="{uid}-m-{i}"
              role="option"
              aria-selected={i === activeIndex}
              class={{ active: i === activeIndex }}
              onmousedown={(e) => {
                e.preventDefault();
                chooseMention(user);
              }}
            >
              <Avatar name={user.displayName} seed={user.did} src={user.avatarUrl} size={32} />
              <span class="m-text"><span class="m-name">{user.displayName}</span><span class="m-handle">@{user.handle}</span></span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>

    {#if polling && poll}
      <fieldset class="poll">
        <legend class="visually-hidden">Poll options</legend>
        {#each poll as option, i (i)}
          <div class="option">
            <label for="{uid}-opt-{i}" class="visually-hidden">Option {i + 1}</label>
            <input
              id="{uid}-opt-{i}"
              value={option}
              oninput={(e) => (poll = poll!.map((o, j) => (j === i ? e.currentTarget.value : o)))}
              placeholder="Option {i + 1}"
              maxlength={LIMITS.pollOptionMax}
              autocomplete="off"
              onkeydown={(e) => {
                if (e.key === 'Enter' && !(e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  if (i === poll!.length - 1) addOption();
                  else document.getElementById(`${uid}-opt-${i + 1}`)?.focus();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            {#if poll.length > LIMITS.pollOptionsMin}
              <IconButton icon="close" label="Remove option {i + 1}" size={36} onclick={() => removeOption(i)} />
            {/if}
          </div>
        {/each}
        <div class="poll-foot">
          {#if poll.length < LIMITS.pollOptionsMax}
            <Button variant="ghost" size="sm" icon="plus" onclick={addOption}>Add option</Button>
          {/if}
          <p class="poll-note">Closes {pollHours} hours after you post. Votes are anonymous: everyone sees the counts, nobody sees who voted for what.</p>
        </div>
        {#if pollProblem}<p class="problem" role="alert"><Icon name="alert" size={16} /> {pollProblem}</p>{/if}
      </fieldset>
    {/if}

    {#if embed}<EmbedCard {embed} onremove={onremoveembed} />{/if}
    <AttachmentTray {uploads} onremove={onremoveupload} />
    {#each rejections as problem (problem)}
      <p class="problem" role="alert"><Icon name="alert" size={16} /> {problem}</p>
    {/each}
    {#if error}<p class="problem" role="alert"><Icon name="alert" size={16} /> {error}</p>{/if}

    <div class="bar">
      {#if onattach}
        <input bind:this={fileInput} type="file" multiple accept={ACCEPTED_MIMES.join(',')} class="visually-hidden" tabindex="-1" onchange={pickFiles} />
        <IconButton
          icon="paperclip"
          label="Attach files"
          disabled={uploads.length >= LIMITS.attachmentsPerItem}
          onclick={() => fileInput?.click()}
        />
      {/if}
      {#if allowPoll}
        <Button variant={polling ? 'soft' : 'ghost'} size="sm" icon="poll" aria-pressed={polling} title={polling ? 'Remove the poll' : 'Make this post a poll'} onclick={togglePoll}>Poll</Button>
      {/if}
      {#if encrypted}<span class="enc"><Icon name="lock" size={16} /> Encrypted</span>{/if}
      <span class="spacer"></span>
      {#if value.length > maxLength * 0.8}
        <span class={['count', { over: value.length > maxLength }]}>{maxLength - value.length}</span>
      {/if}
      {#if variant === 'chat'}
        <IconButton icon="send" label={submitLabel} variant="primary" type="submit" disabled={!canSend} />
      {:else}
        <Button variant="primary" type="submit" size={variant === 'inline' ? 'sm' : 'md'} disabled={!canSend} loading={submitting}>{submitLabel}</Button>
      {/if}
    </div>
  </form>
{/if}

<style>
  .composer {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    min-width: 0;
  }
  .card {
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .inline {
    padding: var(--space-sm) var(--space-md);
    border-radius: var(--radius-lg);
    border: 1px solid var(--control-line);
    background: var(--surface);
  }
  .chat {
    padding: var(--space-sm);
    border-radius: var(--radius-lg);
    border: 1px solid var(--control-line);
    background: var(--surface);
  }
  .composer:focus-within:not(.card) {
    border-color: var(--primary-strong);
  }
  .editor {
    position: relative;
  }
  textarea {
    width: 100%;
    border: 0;
    background: transparent;
    resize: none;
    field-sizing: content;
    min-height: 44px;
    max-height: 40vh;
    padding: var(--space-sm);
    line-height: 1.5;
    border-radius: var(--radius-sm);
  }
  .card textarea {
    min-height: 88px;
  }
  textarea::placeholder {
    color: var(--ink-muted);
  }
  textarea:focus-visible {
    outline: 3px solid var(--focus);
    outline-offset: 0;
  }
  .mentions {
    position: absolute;
    left: 0;
    bottom: calc(100% + 4px);
    z-index: 20;
    width: min(320px, 100%);
    margin: 0;
    padding: var(--space-xs);
    list-style: none;
    border-radius: var(--radius-md);
    border: 1px solid var(--control-line);
    background: var(--surface);
  }
  .card .mentions {
    bottom: auto;
    top: calc(100% + 4px);
  }
  .mentions li {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    min-height: 44px;
    padding: var(--space-xs) var(--space-sm);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
  .mentions li.active {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .m-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .m-name {
    font-weight: var(--weight-bold);
    font-size: var(--text-sm);
  }
  .m-handle {
    font-size: var(--text-xs);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .reply {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-xs) var(--space-xs) var(--space-xs) var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
    color: var(--ink-soft);
    font-size: var(--text-sm);
  }
  .reply-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .spacer {
    flex: 1;
  }
  .enc {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    color: var(--success);
  }
  .count {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    font-variant-numeric: tabular-nums;
    padding: 0 var(--space-sm);
  }
  .count.over {
    color: var(--danger);
    font-weight: var(--weight-bold);
  }
  .poll {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  .option {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
  }
  .option input {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    padding: var(--space-sm) var(--space-md);
    border-radius: var(--radius-md);
    border: 1px solid var(--control-line);
    background: var(--surface);
    color: var(--ink);
  }
  .option input::placeholder {
    color: var(--ink-muted);
  }
  .option input:focus-visible {
    outline: 3px solid var(--focus);
    outline-offset: 0;
    border-color: var(--primary-strong);
  }
  .poll-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-md);
  }
  .poll-note {
    flex: 1 1 16rem;
    margin: 0;
    font-size: var(--text-xs);
    color: var(--ink-soft);
  }
  .problem {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    font-size: var(--text-sm);
    color: var(--danger);
    font-weight: var(--weight-semibold);
  }
</style>
