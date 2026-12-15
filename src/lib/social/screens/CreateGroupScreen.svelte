<!-- Create a group: name and address, description, who can see it, who can join, search listing, pictures. -->
<script lang="ts">
  import { LIMITS, groupAddressFromName, isGroupAddress, type JoinPolicy, type Visibility } from '@dogpark/shared';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import RadioGroup from '../ui/RadioGroup.svelte';
  import TextArea from '../ui/TextArea.svelte';
  import TextField from '../ui/TextField.svelte';
  import Toggle from '../ui/Toggle.svelte';
  import Icon from '../icons/Icon.svelte';
  import ImagePicker from '../components/ImagePicker.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import type { CreateGroupDraft } from './drafts.ts';

  interface Props {
    /** The group host's handle domain, such as `.groups.dogpark.space`. */
    handleSuffix: string;
    addressStatus?: 'unknown' | 'checking' | 'available' | 'taken';
    saving?: boolean;
    error?: string | null;
    oncheckaddress: (address: string) => void;
    onsubmit: (draft: CreateGroupDraft) => void;
  }

  let { handleSuffix, addressStatus = 'unknown', saving = false, error = null, oncheckaddress, onsubmit }: Props = $props();

  let name = $state('');
  let address = $state('');
  let addressEdited = $state(false);
  let description = $state('');
  let visibility = $state<Visibility>('public');
  let joinPolicy = $state<JoinPolicy>('approval');
  let listed = $state(true);
  let avatar = $state<File | null>(null);
  let banner = $state<File | null>(null);
  let submitted = $state(false);

  $effect(() => {
    if (!addressEdited) address = groupAddressFromName(name);
  });
  $effect(() => {
    if (isGroupAddress(address)) {
      const a = address;
      const t = setTimeout(() => oncheckaddress(a), 300);
      return () => clearTimeout(t);
    }
  });

  const nameError = $derived(submitted && !name.trim() ? 'Give the group a name.' : null);
  const addressError = $derived(
    address && !isGroupAddress(address)
      ? 'Use 3 to 63 lowercase letters, numbers and dashes, starting and ending with a letter or number.'
      : addressStatus === 'taken'
        ? 'That address is taken. Try another.'
        : submitted && !address
          ? 'Choose an address.'
          : null,
  );
  const addressHint = $derived(addressStatus === 'checking' ? 'Checking…' : addressStatus === 'available' ? 'Available' : `Used in the group's link: ${address || 'your-group'}${handleSuffix}`);
</script>

<PageHeader title="Create a group" back={{ href: '/groups', label: 'Back to groups' }} />

<form
  class="form stack"
  novalidate
  onsubmit={(e) => {
    e.preventDefault();
    submitted = true;
    if (name.trim() && isGroupAddress(address) && addressStatus !== 'taken') {
      onsubmit({ name: name.trim(), address, description: description.trim(), visibility, joinPolicy, listed, avatar, banner });
    }
  }}
>
  <section class="card stack" aria-labelledby="cg-basics">
    <h2 id="cg-basics" class="section-title">The basics</h2>
    <TextField label="Group name" bind:value={name} maxlength={LIMITS.groupNameMax} error={nameError} placeholder="Logan Square Hardware Club" />
    <TextField
      label="Address"
      bind:value={address}
      suffix={handleSuffix}
      autocapitalize="off"
      spellcheck={false}
      error={addressError}
      hint={addressError ? undefined : addressHint}
      oninput={() => (addressEdited = true)}
    />
    <TextArea label="Description" bind:value={description} maxlength={LIMITS.groupDescriptionMax} rows={4} hint="Who it's for and what happens here." />
  </section>

  <section class="card stack" aria-labelledby="cg-pictures">
    <h2 id="cg-pictures" class="section-title">Pictures</h2>
    <div class="pictures">
      <ImagePicker label="Group picture" shape="square" bind:file={avatar} />
      <ImagePicker label="Banner" shape="wide" bind:file={banner} />
    </div>
  </section>

  <section class="card stack" aria-labelledby="cg-privacy">
    <h2 id="cg-privacy" class="section-title">Privacy</h2>
    <RadioGroup
      legend="Who can see posts"
      bind:value={visibility}
      columns={2}
      options={[
        { value: 'public', label: 'Public', description: 'Any signed-in Dog Park member can read posts. Only group members can post.', icon: 'globe' },
        { value: 'private', label: 'Private', description: 'Only members can see posts, events and channels.', icon: 'lock' },
      ]}
    />
    <RadioGroup
      legend="Who can join"
      bind:value={joinPolicy}
      options={[
        { value: 'open', label: 'Anyone', description: 'People join straight away.' },
        { value: 'approval', label: 'By approval', description: 'People ask to join and an admin approves them.' },
        { value: 'invite', label: 'Invite only', description: 'Only people an admin invites can join.' },
      ]}
    />
    <Toggle label="Show in search" description="People can find this group by searching. Turn off to share it only by link." bind:checked={listed} />
    {#if visibility === 'public' && joinPolicy === 'open'}
      <p class="note"><Icon name="info" size={16} /> Anyone on Dog Park can join and post. You can limit posting to people in an area, or change this, later in the group's settings.</p>
    {/if}
  </section>

  {#if error}<Banner tone="danger">{error}</Banner>{/if}
  <div class="row submit">
    <Button href="/groups" variant="ghost">Cancel</Button>
    <Button type="submit" variant="primary" loading={saving}>Create group</Button>
  </div>
</form>

<style>
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .pictures {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-lg);
    align-items: start;
  }
  @media (max-width: 520px) {
    .pictures {
      grid-template-columns: 1fr;
    }
  }
  .note {
    display: flex;
    gap: var(--space-sm);
    align-items: flex-start;
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .submit {
    justify-content: flex-end;
  }
</style>
