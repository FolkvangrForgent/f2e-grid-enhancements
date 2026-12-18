// The tokens behind a roll, which the system's deferred effects name only by its options.

export const tokenWithSignature = (scene, signature) => scene?.tokens.find(token => token.actor?.signature === signature) ?? null;

// The attacker's token: one controlled, else its first on the viewed scene.
export function attackerToken(actor) {
	const tokens = actor.getActiveTokens(true, true);
	return tokens.find(token => token.object?.controlled) ?? tokens[0] ?? null;
}

// The target is named by its signature among the roll's options, as the system adds the target's own options prefixed.
export function attackTokens(actor, test = []) {
	const signature = test.find(option => option.startsWith('target:signature:'))?.slice('target:signature:'.length);
	const attacker = attackerToken(actor);
	const target = signature ? tokenWithSignature(attacker?.parent, signature) : null;
	return {attacker, target};
}
