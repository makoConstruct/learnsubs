import type { WorkMetadata } from './library/metadata';

type Shown = { text: string; media?: Pick<WorkMetadata, 'titles'> };

/** The film's title for the header strip, with its media's other titles beside it (OtherTitles), which shows while a
 * player has taken the masthead's place (app.css). A page sets it while it shows a film and clears it when it goes. */
export const headTitle = $state<{ shown: Shown | null }>({ shown: null });

/** Shows `title()` in the header while the calling component is mounted and has one. /watch holds the cowatch view, so a
 * component with no title leaves the other's alone. */
export function showHeadTitle(title: () => Shown | null | undefined) {
	$effect(() => {
		const shown = title();
		if (!shown?.text) return;
		headTitle.shown = shown;
		return () => { if (headTitle.shown === shown) headTitle.shown = null; };
	});
}
