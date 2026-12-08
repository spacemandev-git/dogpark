<!--
  Chat details: members, add or remove people (each change starts a new key epoch, so removed people
  cannot read what follows and new people cannot read what came before), notifications (every
  message, badge only, or muted for a while or for good), rename, and for a DM the safety number.
-->
<script lang="ts">
  import { LIMITS, type ChatNotifySettings } from '@dogpark/shared';
  import type { ChatData, Source } from '../../data/types.ts';
  import Icon from '../../ui/Icon.svelte';
  import Chip from '../../ui/Chip.svelte';
  import { untilLabel } from '../../lib/format.ts';
  import { chatChoice, MUTE_CHOICES, type ChatChoice } from '../../lib/notify.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import ListRow from '../../ui/ListRow.svelte';
  import { plural } from '../../lib/format.ts';
  import IconButton from '../../ui/IconButton.svelte';
  import SwitchRow from '../../ui/SwitchRow.svelte';
  import Field from '../../ui/Field.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import { confirm } from '../../ui/dialogs.ts';
  import { toast, toastError } from '../../ui/toast.ts';

  let { source, notify, onretry, onsafety, onsafetywith, onadd, onremove, onleave, onmute, onmutefor, onnotify, onrename, onperson }: {
    source: Source<ChatData>;
    /** My notification settings for this chat. */
    notify: Source<ChatNotifySettings>;
    onretry: () => void;
    onsafety: () => void;
    onadd: () => void;
    onremove: (did: string) => Promise<void>;
    onleave: () => Promise<void>;
    /** The chat member's own "muted until I turn it back on" flag. */
    onmute: (muted: boolean) => Promise<void>;
    /** Mutes for a number of milliseconds from now, for good, or (null) not at all. */
    onmutefor: (mute: number | 'forever' | null) => Promise<void>;
    /** Saves every chat setting at once. */
    onnotify: (settings: ChatNotifySettings) => Promise<void>;
    onrename: (title: string) => Promise<void>;
    onperson: (did: string) => void;
    /** The safety number with one member, for group chats. */
    onsafetywith: (did: string) => void;
  } = $props();

  let title = $state<string | null>(null);
  /** The choice just made, shown until the chat and its settings come back with it. */
  let picked = $state<ChatChoice | null>(null);
  let showSender = $state<boolean | null>(null);
  let now = $state(Date.now());

  // A timed mute runs out while the screen is open.
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  const sameChoice = (a: ChatChoice, b: ChatChoice) => a.kind === b.kind && (a.kind !== 'timed' || b.kind !== 'timed' || Math.abs(a.until - b.until) < 60_000);

  $effect(() => {
    if ($source.status !== 'ready' || $notify.status !== 'ready') return;
    if (picked && sameChoice(picked, chatChoice($source.value.chat.muted, $notify.value, now))) picked = null;
    if (showSender !== null && showSender === $notify.value.showSender) showSender = null;
  });

  async function choose(muted: boolean, s: ChatNotifySettings, next: ChatChoice, mute?: number | 'forever') {
    picked = next;
    try {
      if (mute !== undefined) await onmutefor(mute);
      else {
        // Unmuting: the flag and the timed mute both go, and the push choice is saved with them.
        if (muted) await onmute(false);
        await onnotify({ ...s, push: next.kind === 'all', mutedUntil: 0 });
      }
    } catch (e) {
      picked = null;
      toastError(e);
    }
  }

  async function setShowSender(s: ChatNotifySettings, v: boolean) {
    showSender = v;
    try {
      await onnotify({ ...s, showSender: v });
    } catch (e) {
      showSender = null;
      toastError(e);
    }
  }

  function mutedText(c: ChatChoice): string {
    if (c.kind === 'timed') return `Muted until ${untilLabel(c.until, now)}`;
    if (c.kind === 'forever') return 'Muted until you turn it back on';
    return '';
  }
  let removed = $state<string[]>([]);

  async function remove(did: string, name: string, isMe: boolean) {
    const ok = await confirm(isMe ? 'Leave this chat?' : `Remove ${name}?`, isMe ? 'You will not see new messages. Someone in the chat can add you back.' : 'They will not be able to read new messages.', isMe ? 'Leave' : 'Remove');
    if (!ok) return;
    try {
      if (isMe) await onleave();
      else {
        await onremove(did);
        removed = [...removed, did];
      }
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Chat details">
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: ChatData)}
      {@const shown = d.chat.members.filter((m) => !removed.includes(m.did))}
      <scrollView>
        <stackLayout paddingBottom={32}>
          {#if d.chat.kind === 'group'}
            <Section title="Name">
              <stackLayout padding="0 16">
                <Field label="Chat name" value={title ?? (d.chat.titleStatus === 'ok' ? d.chat.title : '')} onchange={(v) => (title = v)} maxLength={LIMITS.chatTitleMax} help="Encrypted, like the messages." />
                {#if title !== null && title.trim() !== d.chat.title}
                  <Button text="Save name" variant="soft" size="sm" marginTop={8} horizontalAlignment="left" ontap={() => onrename(title!.trim()).then(() => toast('Renamed')).catch(toastError)} />
                {/if}
              </stackLayout>
            </Section>
          {/if}
          {#if $notify.status === 'ready'}
            {@const s = $notify.value}
            {@const current = chatChoice(d.chat.muted, s, now)}
            {@const choice = picked ?? current}
            <Section title="Notifications" marginTop={8}>
              {#each [{ kind: 'all', title: 'Every message', subtitle: 'An alert for each new message' }, { kind: 'badge', title: 'Badge only, no alerts', subtitle: 'New messages count on the Chats tab, without alerts' }] as o (o.kind)}
                {@const on = choice.kind === o.kind}
                <ListRow title={o.title} subtitle={o.subtitle} a11y={`${o.title}${on ? ', selected' : ''}`} ontap={() => !on && choose(d.chat.muted, s, { kind: o.kind as 'all' | 'badge' })}>
                  {#snippet trailing()}
                    {#if on}<Icon name="check" class="brand" />{/if}
                  {/snippet}
                </ListRow>
              {/each}
              <stackLayout padding="8 16">
                <label text="Mute for" class="ink w-semibold" accessibilityHidden={true} />
                {#if choice.kind === 'timed' || choice.kind === 'forever'}
                  <label text={mutedText(choice)} class="caption brand" textWrap={true} marginTop={2} />
                {:else}
                  <label text="No alerts and no badge while muted" class="caption soft" textWrap={true} marginTop={2} accessibilityHidden={true} />
                {/if}
                <wrapLayout marginTop={6}>
                  {#each MUTE_CHOICES as m (m.label)}
                    <Chip text={m.label} on={m.mute === 'forever' && choice.kind === 'forever'} a11y={`Mute for ${m.label}`} marginRight={8} marginBottom={6}
                      ontap={() => choose(d.chat.muted, s, m.mute === 'forever' ? { kind: 'forever' } : { kind: 'timed', until: Date.now() + m.mute }, m.mute)} />
                  {/each}
                </wrapLayout>
              </stackLayout>
              <SwitchRow label="Show who sent it in alerts" description="Off: an alert says only that a message arrived." checked={showSender ?? s.showSender} onchange={(v) => setShowSender(s, v)} margin="0 16" />
            </Section>
          {/if}
          {#if d.chat.kind === 'dm' && d.chat.other?.e2eePublicKey}
            <ListRow title="Verify safety number" subtitle="Compare with the other person to make sure no one is in the middle" icon="verified" chevron={true} ontap={onsafety} />
          {/if}
          <Section title={plural(shown.length, 'person', 'people')} action={d.chat.kind === 'group' && d.chat.canManage ? 'Add' : ''} onaction={onadd} marginTop={8}>
            {#each shown as m (m.did)}
              {@const name = m.person.displayName || m.person.handle}
              {@const changed = d.chat.changedKeys.some((p) => p.did === m.did)}
              <gridLayout rows="auto" columns="auto, *, auto, auto" class="row" ontap={() => onperson(m.did)}>
                <Avatar col={0} {name} id={m.did} src={m.person.avatarUrl} />
                <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                  <label text={m.isMe ? `${name} (you)` : name} class="ink w-bold" />
                  <label text={changed ? 'Encryption key changed' : m.role === 'owner' ? 'Chat owner' : m.role === 'admin' ? 'Chat admin' : `@${m.person.handle}`} class={changed ? 'caption danger' : 'caption soft'} />
                </stackLayout>
                {#if d.chat.kind === 'group' && !m.isMe && m.person.e2eePublicKey}
                  <IconButton col={2} name="verified" label={`Safety number with ${name}`} ontap={() => onsafetywith(m.did)} />
                {/if}
                {#if d.chat.kind === 'group' && (m.isMe || (d.chat.canManage && m.role !== 'owner'))}
                  <Button col={3} text={m.isMe ? 'Leave' : 'Remove'} size="sm" variant="quiet" ontap={() => remove(m.did, name, m.isMe)} />
                {/if}
              </gridLayout>
            {/each}
          </Section>
          <label text="Adding or removing someone changes the chat key. New people cannot read earlier messages, and people who leave cannot read later ones." class="caption faint" textWrap={true} margin="16" />
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
