<!-- Reports a post, comment, message or member to the group's moderators. -->
<script lang="ts">
  import { REPORT_REASONS, type ReportReason } from '@dogpark/shared';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import RadioGroup from '../ui/RadioGroup.svelte';
  import TextArea from '../ui/TextArea.svelte';

  interface Props {
    open?: boolean;
    what: string;
    onsubmit: (report: { reason: ReportReason; text: string }) => void;
  }

  let { open = $bindable(false), what, onsubmit }: Props = $props();
  let reason = $state<ReportReason>('spam');
  let text = $state('');

  const LABELS: Record<ReportReason, { label: string; description: string }> = {
    spam: { label: 'Spam', description: 'Ads, scams or the same thing posted over and over.' },
    violation: { label: 'Breaks the group rules', description: 'Something the group says is not allowed.' },
    misleading: { label: 'Misleading', description: 'False information that could mislead people.' },
    nsfw: { label: 'Sexual or graphic', description: 'Nudity, sexual content or graphic violence.' },
    rude: { label: 'Rude or harassing', description: 'Insults, bullying or harassment.' },
    other: { label: 'Something else', description: 'Tell the moderators what is wrong.' },
  };
  const options = REPORT_REASONS.map((value) => ({ value, ...LABELS[value] }));
</script>

<Modal bind:open title="Report {what}" description="Only this group's moderators see reports. They will not see who sent it unless you say so.">
  <div class="stack">
    <RadioGroup legend="What is wrong?" {options} bind:value={reason} />
    <TextArea label="Anything else moderators should know (optional)" bind:value={text} rows={3} maxlength={2000} />
  </div>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)}>Cancel</Button>
    <Button
      variant="primary"
      icon="flag"
      onclick={() => {
        open = false;
        onsubmit({ reason, text: text.trim() });
        text = '';
      }}>Send report</Button
    >
  {/snippet}
</Modal>
