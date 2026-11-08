/** The film's title for the header strip, which shows it while a player has taken the masthead's place (app.css). A page
 * sets it while it shows a film and clears it when it goes. */
export const headTitle = $state({ text: '' });

/** Shows `text()` in the header while the calling component is mounted and has one. /watch holds the cowatch view, so a
 * component with no title leaves the other's alone. */
export function showHeadTitle(text: () => string | undefined) {
	$effect(() => {
		const shown = text();
		if (!shown) return;
		headTitle.text = shown;
		return () => { if (headTitle.text === shown) headTitle.text = ''; };
	});
}
