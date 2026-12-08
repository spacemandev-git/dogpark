<!--
  Who's in a chat, and how it notifies this person. In group chats, owners and admins add and remove people and rename the chat;
  anyone can leave. Every change starts a new key, so people removed can't read what comes next and
  new people can't read what came before; the screen says so. Each other person has a safety number
  to compare, and a marker while their encryption key has changed.
-->
<script lang="ts">
  import type { ChatNotifySettings, UserSummary } from '@dogpark/shared';
  import Avatar from '../../ui/Avatar.svelte';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import Menu from '../../ui/Menu.svelte';
  import Modal from '../../ui/Modal.svelte';
  import Tag from '../../ui/Tag.svelte';
  import TextField from '../../ui/TextField.svelte';
  import IconButton from '../../ui/IconButton.svelte';
  import { LIMITS } from '@dogpark/shared';
  import { afterSend } from '../../send.ts';
  import ChatNotifySection, { type ChatMuteChoice } from '../../components/ChatNotifySection.svelte';
  import ConfirmDialog from '../../components/ConfirmDialog.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import type { MenuItem } from '../../ui/types.ts';
  import { chatPath } from '../../paths.ts';
  import type { ChatMemberView, ChatPreview, SendResult, Viewer } from '../../types.ts';

  interface Props {
    chat: ChatPreview;
    viewer: Viewer;
    members: readonly ChatMemberView[];
    searchResults: readonly UserSummary[];
    busy?: boolean;
    error?: string | null;
    onsearch: (query: string) => void;
    onadd: (dids: string[]) => void;
    onremove: (did: string) => void;
    onsetrole: (did: string, role: 'admin' | 'member') => void;
    onleave: () => void;
    /** This chat's notification settings, with the defaults filled in. */
    notify: ChatNotifySettings;
    now: number;
    notifyBusy?: boolean;
    /** Mutes for a while or for good; answers false when it failed. */
    onmute: (mute: ChatMuteChoice) => Promise<boolean> | boolean;
    /** Unmutes, with or without alerts; answers false when it failed. */
    onunmute: (push: boolean) => Promise<boolean> | boolean;
    onnotifychange: (change: Partial<ChatNotifySettings>) => Promise<boolean> | boolean;
    /** Where the safety number with one person is. */
    safetyHref?: (did: string) => string;
    /** Group chats: renames; answers false when it failed, which keeps the dialog open. */
    onrename?: (title: string) => SendResult;
    renaming?: boolean;
    renameError?: string | null;
  }

  let {
    chat,
    viewer,
    members,
    searchResults,
    busy = false,
    error = null,
    onsearch,
    onadd,
    onremove,
    onsetrole,
    onleave,
    notify,
    now,
    notifyBusy = false,
    onmute,
    onunmute,
    onnotifychange,
    safetyHref,
    onrename,
    renaming = false,
    renameError = null,
  }: Props = $props();
  const changed = $derived(new Set((chat.changedKeys ?? []).map((u) => u.did)));
  let renameOpen = $state(false);
  let newTitle = $state('');
  const me = $derived(members.find((m) => m.user.did === viewer.user.did));
  const isGroup = $derived(chat.chat.kind === 'group');
  const canManage = $derived(isGroup && (me?.member.role === 'owner' || me?.member.role === 'admin'));
  let addOpen = $state(false);
  let query = $state('');
  let removing = $state<ChatMemberView | null>(null);
  let removeOpen = $state(false);
  let leaveOpen = $state(false);
  const inChat = $derived(new Set(members.map((m) => m.user.did)));
  const ROLE = { owner: 'Owner', admin: 'Admin', member: '' } as const;

  function menuFor(m: ChatMemberView): MenuItem[] {
    const items: MenuItem[] = [];
    if (me?.member.role === 'owner')
      items.push(m.member.role === 'admin' ? { label: 'Make member', icon: 'userMinus', onselect: () => onsetrole(m.user.did, 'member') } : { label: 'Make admin', icon: 'shield', onselect: () => onsetrole(m.user.did, 'admin') });
    items.push({
      label: 'Remove from chat',
      icon: 'userMinus',
      danger: true,
      onselect: () => {
        removing = m;
        removeOpen = true;
      },
    });
    return items;
  }
</script>

<PageHeader title="People" subtitle={chat.title} back={{ href: chatPath(chat.chat.id), label: 'Back to chat' }}>
  {#snippet actions()}
    {#if canManage}
      {#if onrename}<Button
          icon="edit"
          onclick={() => {
            newTitle = chat.title;
            renameOpen = true;
          }}>Rename</Button
        >{/if}
      <Button icon="userPlus" variant="primary" onclick={() => (addOpen = true)}>Add people</Button>
    {/if}
  {/snippet}
</PageHeader>

<div class="stack">
  {#if error}<Banner tone="danger">{error}</Banner>{/if}
  <ul class="list" role="list">
    {#each members as m (m.user.did)}
      <li class="person">
        <Avatar name={m.user.displayName} seed={m.user.did} src={m.user.avatarUrl} size={44} />
        <span class="names">
          <strong>{m.user.displayName}{m.user.did === viewer.user.did ? ' (you)' : ''}</strong>
          <span class="muted small">@{m.user.handle}</span>
          {#if changed.has(m.user.did)}<span class="changed"><Tag tone="warning" icon="key">Key changed</Tag></span>{/if}
        </span>
        {#if ROLE[m.member.role as keyof typeof ROLE]}<Tag tone="brand">{ROLE[m.member.role as keyof typeof ROLE]}</Tag>{/if}
        {#if safetyHref && m.user.did !== viewer.user.did}
          <IconButton icon="shield" label="Safety number with {m.user.displayName}" href={safetyHref(m.user.did)} />
        {/if}
        {#if canManage && m.user.did !== viewer.user.did && m.member.role !== 'owner'}
          <Menu label="Options for {m.user.displayName}" items={menuFor(m)} />
        {/if}
      </li>
    {/each}
  </ul>

  <ChatNotifySection muted={chat.muted} settings={notify} {now} busy={notifyBusy} {onmute} {onunmute} onchange={onnotifychange} />

  {#if isGroup}
    <p class="small muted">When people join or leave, the chat gets a new key. People who leave can't read new messages, and people who join can't read earlier ones.</p>
    <div><Button variant="danger" icon="signOut" loading={busy} onclick={() => (leaveOpen = true)}>Leave chat</Button></div>
  {/if}
</div>

<Modal bind:open={addOpen} title="Add people" description="They'll see messages from now on, not earlier ones.">
  <TextField label="Search by name or handle" icon="search" type="search" bind:value={query} oninput={() => onsearch(query.trim())} />
  {#if query.trim()}
    <ul class="results" role="list">
      {#each searchResults as user (user.did)}
        <li class="person">
          <Avatar name={user.displayName} seed={user.did} src={user.avatarUrl} size={36} />
          <span class="names"><strong>{user.displayName}</strong><span class="muted small">@{user.handle}</span></span>
          {#if inChat.has(user.did)}
            <span class="muted small">In chat</span>
          {:else}
            <Button
              size="sm"
              onclick={() => {
                onadd([user.did]);
                addOpen = false;
                query = '';
              }}>Add</Button
            >
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</Modal>

<Modal bind:open={renameOpen} title="Rename chat" description="The name is encrypted too: only people in the chat see it." size="sm">
  <form
    id="rename-form"
    onsubmit={(e) => {
      e.preventDefault();
      if (newTitle.trim() && onrename) afterSend(onrename(newTitle.trim()), () => (renameOpen = false));
    }}
  >
    <TextField label="Chat name" bind:value={newTitle} maxlength={LIMITS.chatTitleMax} error={renameError} />
  </form>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (renameOpen = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="rename-form" loading={renaming} disabled={!newTitle.trim() || newTitle.trim() === chat.title}>Rename</Button>
  {/snippet}
</Modal>

<ConfirmDialog bind:open={removeOpen} title="Remove {removing?.user.displayName ?? ''}?" body="They won't be able to read anything sent after this." confirmLabel="Remove" onconfirm={() => removing && onremove(removing.user.did)} />
<ConfirmDialog bind:open={leaveOpen} title="Leave {chat.title}?" body="You won't see new messages. Someone in the chat would have to add you back." confirmLabel="Leave chat" onconfirm={onleave} />

<style>
  .list,
  .results {
    margin: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .results {
    margin-top: var(--space-md);
  }
  .person {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-md);
  }
  .person + .person {
    border-top: 1px solid var(--line);
  }
  .names {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .names > strong,
  .names > .small {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .changed {
    margin-top: 2px;
  }
</style>
