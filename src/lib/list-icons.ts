// The emoji our list templates use are drawn as line icons; any other emoji is shown as it is.

const LINE_ICONS: Record<string, string> = {
	'🎬': 'film',
	'📺': 'tv',
	'🎮': 'gamepad',
	'🎲': 'die',
	'📚': 'closed-book',
	'📖': 'book',
	'🎤': 'mic',
	'💿': 'disc',
	'🥃': 'tumbler',
	'🍷': 'wine',
	'🧀': 'cheese',
	'🌶': 'chili',
	'🐈': 'cat'
};

/** The Icon name for a list's emoji, or null to show the emoji itself */
export function listIconName(emoji: string): string | null {
	// Some keyboards add the "show as emoji" mark (U+FE0F) and some leave it off
	return LINE_ICONS[emoji.replace(/\uFE0F/g, '')] ?? null;
}
