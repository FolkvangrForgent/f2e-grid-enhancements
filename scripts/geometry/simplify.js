// Douglas-Peucker on a closed ring of [x, y] corners.

// To the line through a and b, or to a when they are the same point.
function distanceToLine(x, y, ax, ay, bx, by) {
	const length = Math.hypot(bx - ax, by - ay);
	return length ? Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length : Math.hypot(x - ax, y - ay);
}

// The indexes of the ring's corners kept: the two it is split at, and each corner farther than tolerance pixels from the chord
// between the corners kept on either side of it.
export function ringCornersKept(corners, tolerance, splitStart, splitEnd) {
	const kept = new Set([splitStart, splitEnd]);
	const runs = [
		[splitStart, splitEnd],
		[splitEnd, splitStart]
	];
	while (runs.length) {
		const [from, to] = runs.pop();
		const [[ax, ay], [bx, by]] = [corners[from], corners[to]];
		let farthest = -1;
		let farthestDistance = tolerance;
		for (let index = (from + 1) % corners.length; index !== to; index = (index + 1) % corners.length) {
			const distance = distanceToLine(corners[index][0], corners[index][1], ax, ay, bx, by);
			if (distance > farthestDistance) {
				farthestDistance = distance;
				farthest = index;
			}
		}
		if (farthest < 0) {
			continue;
		}
		kept.add(farthest);
		runs.push([from, farthest], [farthest, to]);
	}
	return kept;
}
