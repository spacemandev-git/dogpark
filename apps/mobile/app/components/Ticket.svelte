<!--
  The person's ticket for an event: a QR code drawn natively from the ticket code, with the whole
  code in text as a fallback for the manual entry at the door. The code is a signed token, so the
  host needs all of it; it is selectable so it can be copied and sent. Drawn dark on light in both themes so scanners read it.
-->
<script lang="ts">
  import { LIGHT } from '@dogpark/shared/theme';
  import { qrImage } from '../lib/native/qr-image.ts';
  let { code, name, eventName, ...rest }: { code: string; name: string; eventName: string; [key: string]: unknown } = $props();
  const image = $derived(qrImage(code, LIGHT.ink, '#FFFFFF', 10));
  const shortCode = $derived(code.slice(-8).toUpperCase());
</script>

<stackLayout {...rest} class="card" accessible={true} accessibilityLabel={`Your ticket for ${eventName}. Show this QR code at the door. Code ending ${shortCode.split('').join(' ')}`}>
  <label text="Your ticket" class="overline soft center" />
  <label text={name} class="h3 ink center" marginTop={4} />
  <gridLayout width={232} height={232} backgroundColor="#FFFFFF" borderRadius={14} horizontalAlignment="center" marginTop={12}>
    <image src={image} width={224} height={224} stretch="aspectFit" />
  </gridLayout>
  <label text="Show this at the door. If the scanner cannot read it, the host can type or paste this code:" class="caption soft center" textWrap={true} marginTop={10} />
  <textView text={code} editable={false} class="caption ink" fontFamily="monospace" marginTop={6} padding={8} borderRadius={10} backgroundColor="transparent" accessibilityLabel="Ticket code" />
</stackLayout>
