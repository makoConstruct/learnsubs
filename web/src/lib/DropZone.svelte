<script lang="ts">
	import type { Snippet } from 'svelte';
	import { canPick, type PickerType } from './saveas.ts';
	// With `picker`, a single chosen or dropped file also comes with its handle where the browser offers one (Chromium).
	// `inline` makes a small target that sits in a line of text.
	let { accept, multiple = false, picker, inline = false, onfiles, children }: {
		accept: string; multiple?: boolean; picker?: PickerType[]; inline?: boolean;
		onfiles: (f: File[], handle?: FileSystemFileHandle | null) => void; children: Snippet;
	} = $props();
	let over = $state(false);
	const take = (fs: FileList | null | undefined) => fs?.length && onfiles([...fs]);

	function drop(e: DragEvent) {
		e.preventDefault();
		over = false;
		const item = e.dataTransfer?.items[0];
		// Must be asked for during the drop event, before awaiting anything.
		const h = picker && !multiple && item?.kind === 'file' ? item.getAsFileSystemHandle?.() : undefined;
		if (!h) return take(e.dataTransfer?.files);
		const files = [...e.dataTransfer!.files];
		h.then((h) => (h?.kind === 'file' ? h as FileSystemFileHandle : null), () => null).then((h) => files.length && onfiles(files, h));
	}
	async function click(e: MouseEvent) {
		// Clicking the label (or a key on the focused input) arrives here; cancelling it keeps the plain dialog shut.
		if (!picker || multiple || !canPick()) return; // the plain file input
		e.preventDefault();
		try {
			const [h] = await window.showOpenFilePicker!({ types: picker, id: 'video' });
			onfiles([await h.getFile()], h);
		} catch {
			// cancelled
		}
	}
</script>

<label
	class="drop"
	class:over
	class:inline
	ondragenter={(e) => { e.preventDefault(); over = true; }}
	ondragover={(e) => { e.preventDefault(); over = true; }}
	ondragleave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) over = false; }}
	ondrop={drop}
>
	<input type="file" {accept} {multiple} onclick={click} onchange={(e) => { take(e.currentTarget.files); e.currentTarget.value = ''; }} />
	{@render children()}
</label>
