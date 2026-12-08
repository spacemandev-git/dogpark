<!--
  New group, as a modal: name, address (checked against the group host as it is typed), description,
  who can see it, how people join, whether it is listed, and pictures. The person creating it
  becomes its first admin.
-->
<script lang="ts">
  import { groupAddressFromName, isGroupAddress, LIMITS, type JoinPolicy, type Visibility } from '@dogpark/shared';
  import type { GroupDraft, PickedFile } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import Field from '../../ui/Field.svelte';
  import Segmented from '../../ui/Segmented.svelte';
  import SwitchRow from '../../ui/SwitchRow.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Section from '../../ui/Section.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import { toastError } from '../../ui/toast.ts';

  let {
    oncheckaddress,
    onpickimage,
    oncreate,
    onclose,
  }: {
    oncheckaddress: (address: string) => Promise<{ available: boolean; handle: string }>;
    /** Square for the group picture, 3:1 for the banner. */
    onpickimage: (shape: 'square' | 'banner') => Promise<PickedFile | null>;
    oncreate: (draft: GroupDraft) => Promise<void>;
    onclose: () => void;
  } = $props();

  const VIS: Visibility[] = ['public', 'private'];
  const POLICY: JoinPolicy[] = ['open', 'approval', 'invite'];

  let name = $state('');
  let address = $state('');
  let addressEdited = $state(false);
  let description = $state('');
  let vis = $state(0);
  let policy = $state(1);
  let listed = $state(true);
  let avatar = $state<PickedFile | null>(null);
  let banner = $state<PickedFile | null>(null);
  let check = $state<{ address: string; available: boolean; handle: string } | null>(null);
  let checking = $state(false);
  let creating = $state(false);
  let error = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;

  const addressValid = $derived(isGroupAddress(address));
  const addressMessage = $derived(
    !address ? '' : !addressValid ? 'Use 3 to 63 lowercase letters, numbers and dashes, starting and ending with a letter or number.' : check && check.address === address && !check.available ? 'That address is taken.' : '',
  );
  const canCreate = $derived(!!name.trim() && addressValid && check?.address === address && check.available && !creating);

  function nameTyped(v: string) {
    name = v;
    if (!addressEdited) addressTyped(groupAddressFromName(v), false);
  }

  function addressTyped(v: string, byHand = true) {
    address = v.trim().toLowerCase();
    if (byHand) addressEdited = true;
    clearTimeout(timer);
    if (!isGroupAddress(address)) return;
    timer = setTimeout(async () => {
      const asked = address;
      checking = true;
      try {
        const r = await oncheckaddress(asked);
        if (asked === address) check = { address: asked, ...r };
      } catch {
        check = null;
      } finally {
        checking = false;
      }
    }, 350);
  }

  async function pick(which: 'avatar' | 'banner') {
    try {
      const f = await onpickimage(which === 'avatar' ? 'square' : 'banner');
      if (f) which === 'avatar' ? (avatar = f) : (banner = f);
    } catch (e) {
      toastError(e);
    }
  }

  async function create() {
    error = '';
    creating = true;
    try {
      await oncreate({ name: name.trim(), address, description: description.trim(), visibility: VIS[vis]!, joinPolicy: POLICY[policy]!, listed, avatar, banner });
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not create the group.';
    } finally {
      creating = false;
    }
  }
</script>

<Screen title="New group" lead="close" onlead={onclose}>
  <scrollView>
    <stackLayout padding="0 16 32 16">
      <Field label="Name" value={name} onchange={nameTyped} maxLength={LIMITS.groupNameMax} autocapitalize="words" hint="Bernal Heights Dogs" />
      <Field label="Address" value={address} onchange={(v) => addressTyped(v)} autocapitalize="none" autocorrect={false} hint="bernal-dogs" marginTop={12} error={addressMessage}
        help={checking ? 'Checking…' : check && check.address === address && check.available ? `Available: @${check.handle}` : 'Part of the group’s handle. It cannot be changed later.'} />
      <Field label="Description" bind:value={description} multiline={true} maxLength={LIMITS.groupDescriptionMax} hint="Who the group is for and what happens in it" marginTop={12} />

      <Section inset={false} title="Who can see posts" marginTop={16}>
        <Segmented items={['Public', 'Private']} bind:selected={vis} />
        <label text={vis === 0 ? 'Anyone signed in to Dog Park can read posts. Only members can post.' : 'Only members can see posts, events and the member list.'} class="caption soft" textWrap={true} marginTop={6} />
      </Section>

      <Section inset={false} title="How people join" marginTop={16}>
        <Segmented items={['Anyone', 'Ask to join', 'Invite only']} bind:selected={policy} />
        <label text={['Anyone can join straight away.', 'People ask, and an admin approves them.', 'Only people a member invites can join.'][policy]!} class="caption soft" textWrap={true} marginTop={6} />
      </Section>

      <SwitchRow label="Show in search" description="Turn off to keep the group out of search. People can still join with a link or invite." bind:checked={listed} marginTop={16} />

      <Section inset={false} title="Pictures" marginTop={16}>
        <gridLayout rows="auto" columns="auto, *">
          <Avatar col={0} name={name || 'New group'} id={address || 'new'} src={avatar?.previewPath ?? ''} size={56} square={true} />
          <stackLayout col={1} marginLeft={12}>
            <Button text={avatar ? 'Change icon' : 'Add an icon'} variant="ghost" size="sm" horizontalAlignment="left" ontap={() => pick('avatar')} />
            <Button text={banner ? `Banner: ${banner.name}` : 'Add a banner'} variant="ghost" size="sm" horizontalAlignment="left" ontap={() => pick('banner')} />
          </stackLayout>
        </gridLayout>
      </Section>

      <label text="You will be the group’s first admin. You can add roles, channels and an area for who can post after it is created." class="caption soft" textWrap={true} marginTop={16} />
      {#if error}<InlineError text={error} marginTop={12} />{/if}
      <Button text="Create group" busy={creating} disabled={!canCreate} marginTop={16} ontap={create} />
    </stackLayout>
  </scrollView>
</Screen>
