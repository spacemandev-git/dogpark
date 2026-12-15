<!--
  Upload, replace or remove your picture (posts to /account?/avatar and ?/removeAvatar).
  Without JavaScript it is a plain file upload. With it, a large photo is scaled down in the
  browser first (a phone photo is often 3–8 MB; 1600px JPEG is plenty for a 512px avatar), and
  a preview shows what was picked.
-->
<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import Avatar from './Avatar.svelte';

	interface Props {
		owner: { id: string; name: string; avatarVersion: number };
		error?: string | null;
		saved?: boolean;
		removed?: boolean;
	}

	let { owner, error = null, saved = false, removed = false }: Props = $props();

	const MAX_BYTES = 5 * 1024 * 1024;
	const MAX_EDGE = 1600;

	let busy = $state(false);
	let localError = $state<string | null>(null);
	let preview = $state<string | null>(null);

	const shownError = $derived(localError ?? error);

	function pick(event: Event & { currentTarget: HTMLInputElement }) {
		localError = null;
		if (preview) URL.revokeObjectURL(preview);
		const file = event.currentTarget.files?.[0];
		preview = file ? URL.createObjectURL(file) : null;
	}

	/** Scales a photo so its long edge is at most MAX_EDGE, as JPEG. Returns null if it cannot. */
	async function shrink(file: File): Promise<File | null> {
		try {
			const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
			const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
			if (scale === 1 && file.size < 1024 * 1024) {
				bitmap.close();
				return file;
			}
			const canvas = document.createElement('canvas');
			canvas.width = Math.round(bitmap.width * scale);
			canvas.height = Math.round(bitmap.height * scale);
			canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			bitmap.close();
			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
			if (!blob) return null;
			return new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
		} catch {
			// The browser cannot decode it (HEIC on most desktops, say): let the server decide.
			return null;
		}
	}

	const submitUpload: SubmitFunction = async ({ formData, cancel }) => {
		localError = null;
		const file = formData.get('avatar');
		if (!(file instanceof File) || file.size === 0) {
			localError = 'Choose a photo first.';
			cancel();
			return;
		}
		busy = true;
		const smaller = await shrink(file);
		const upload = smaller ?? file;
		if (upload.size > MAX_BYTES) {
			localError = 'That photo is over 5 MB. Choose a smaller one.';
			busy = false;
			cancel();
			return;
		}
		formData.set('avatar', upload);
		return async ({ update, result }) => {
			await update();
			busy = false;
			if (result.type === 'success') {
				if (preview) URL.revokeObjectURL(preview);
				preview = null;
			}
		};
	};

	const submitRemove: SubmitFunction = () => {
		busy = true;
		return async ({ update }) => {
			await update();
			busy = false;
		};
	};
</script>

<div class="uploader">
	<div class="current">
		{#if preview}
			<img class="preview" src={preview} alt="What you chose, not saved yet" width="128" height="128" />
		{:else}
			<Avatar {owner} size={128} />
		{/if}
		{#if preview}<p class="help">Not saved yet.</p>{/if}
	</div>

	<div class="stack controls">
		{#if shownError}
			<p class="alert danger" role="alert">Picture not saved. {shownError}</p>
		{:else if saved}
			<p class="alert ok" role="status">Picture saved. It shows in every community now.</p>
		{:else if removed}
			<p class="alert" role="status">Picture removed. Your initials show instead.</p>
		{/if}

		<form method="POST" action="?/avatar" enctype="multipart/form-data" class="stack" use:enhance={submitUpload}>
			<div class="field">
				<label class="label" for="avatar-file">{owner.avatarVersion > 0 ? 'Replace picture' : 'Add a picture'}</label>
				<input
					id="avatar-file"
					class="input file"
					type="file"
					name="avatar"
					accept="image/jpeg,image/png,image/webp"
					required
					onchange={pick}
					aria-describedby="avatar-help"
				/>
				<p class="help" id="avatar-help">JPEG, PNG or WebP, up to 5 MB. It is cropped to a square.</p>
			</div>
			<div class="row">
				<button class="btn" type="submit" disabled={busy}>{busy ? 'Working…' : 'Upload picture'}</button>
			</div>
		</form>

		{#if owner.avatarVersion > 0}
			<form method="POST" action="?/removeAvatar" use:enhance={submitRemove}>
				<button class="btn ghost" type="submit" disabled={busy}>Remove picture</button>
			</form>
		{/if}
	</div>
</div>

<style>
	.uploader {
		display: flex;
		flex-wrap: wrap;
		gap: 24px;
		align-items: flex-start;
	}

	.current {
		display: grid;
		gap: 8px;
		justify-items: center;
	}

	.preview {
		border-radius: 50%;
		object-fit: cover;
	}

	.controls {
		flex: 1 1 17rem;
		min-width: 0;
	}

	.file {
		padding: 8px;
	}
</style>
