interface SharedList {
	id: number;
	own: boolean;
	ownerName: string | null;
	otherPeople: string[];
}

/** Who else will see the albums if the list picked (its id as the select has it) is used; null: nobody */
export function sharingWarning(lists: SharedList[], id: string) {
	const l = lists.find((x) => String(x.id) === id);
	if (!l || !l.otherPeople.length) return null;
	const names = l.otherPeople.join(' and ');
	return l.own
		? `${names} can see this list, so your albums will appear for them too.`
		: `This adds your albums to ${l.ownerName}'s list. ${names} and anyone else it's shared with will see them, without your plays.`;
}
