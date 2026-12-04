// The gap between two convex volumes by GJK, for gridless distances between ellipsoids. A volume is {x, y, z} (its centre),
// xRadius, yRadius, zRadius and shape: 'box', or anything else for an ellipsoid. The GJK code below is what AI (Claude
// Sonnet 5.5) wrote to calculate distances for gridless ellipsoids.

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const subtract = (a, b) => ({x: a.x - b.x, y: a.y - b.y, z: a.z - b.z});
const negate = a => ({x: -a.x, y: -a.y, z: -a.z});
const lengthSquared = a => a.x * a.x + a.y * a.y + a.z * a.z;

const NO_GAP = Object.freeze({x: 0, y: 0, z: 0});

// The vector across the gap from the first volume to the second (the closest point of their Minkowski difference to the
// origin), or no gap when they touch or overlap.
const MAX_GJK_ITERATIONS = 64;
export function convexVolumeGap(volumeA, volumeZ) {
	let direction = subtract(volumeZ, volumeA);
	let simplex = [];
	let closest = null;
	let closestLength;
	let closestSquaredLength;
	let squared;
	for (let iteration = 0; iteration < MAX_GJK_ITERATIONS; iteration++) {
		const vertex = subtract(support(volumeA, direction), support(volumeZ, negate(direction)));
		if (closest && closestSquaredLength - dot(closest, vertex) <= 1e-9 * closestLength) {
			break;
		}
		simplex.push(vertex);
		({closest, simplex, squared} = closestOnSimplex(simplex));
		if (squared <= 1e-24 * lengthSquared(vertex)) {
			return NO_GAP;
		}
		if (squared === closestSquaredLength) {
			break;
		}
		closestSquaredLength = squared;
		closestLength = Math.sqrt(closestSquaredLength);
		direction = negate(closest);
	}
	return closest;
}

function support(volume, direction) {
	if (volume.shape === 'box') {
		return {
			x: volume.x + (direction.x >= 0 ? volume.xRadius : -volume.xRadius),
			y: volume.y + (direction.y >= 0 ? volume.yRadius : -volume.yRadius),
			z: volume.z + (direction.z >= 0 ? volume.zRadius : -volume.zRadius)
		};
	}
	const xScaled = volume.xRadius * direction.x;
	const yScaled = volume.yRadius * direction.y;
	const zScaled = volume.zRadius * direction.z;
	const scaledLength = Math.hypot(xScaled, yScaled, zScaled);
	if (scaledLength === 0) {
		return {
			x: volume.x,
			y: volume.y,
			z: volume.z
		};
	}
	return {
		x: volume.x + (volume.xRadius * xScaled) / scaledLength,
		y: volume.y + (volume.yRadius * yScaled) / scaledLength,
		z: volume.z + (volume.zRadius * zScaled) / scaledLength
	};
}

// Closest point to the origin on the convex hull of up to 4 points, plus the minimal sub simplex that carries it.
// Tries every subset of the points (a vertex, edge, triangle or tetrahedron); the true closest point lies in
// the interior of exactly one of them, and is found as the nearest subset whose weights are all non-negative.
function closestOnSimplex(points) {
	let nearest = null;
	// each bit of subsetMask selects one point, so this visits every non-empty subset
	for (let subsetMask = 1; subsetMask < 1 << points.length; subsetMask++) {
		const subset = points.filter((vertex, index) => subsetMask & (1 << index));
		const weights = affineWeights(subset);
		// skip degenerate subsets and subsets whose closest point falls outside their hull (negative weight);
		// the small tolerance absorbs rounding for points that sit on a boundary
		if (!weights || weights.some(weight => weight < -1e-12)) {
			continue;
		}
		const point = {x: 0, y: 0, z: 0};
		subset.forEach((vertex, index) => {
			point.x += weights[index] * vertex.x;
			point.y += weights[index] * vertex.y;
			point.z += weights[index] * vertex.z;
		});
		const squared = lengthSquared(point);
		if (!nearest || squared < nearest.squared - 1e-15) {
			nearest = {squared, closest: point, simplex: subset};
		}
	}
	// a single point subset always has weights [1], so nearest is always set
	return nearest;
}

// Closest point to the origin on the affine hull (unbounded line, plane or space through the points),
// returned as barycentric weights summing to 1, or null if the points are degenerate (e.g. collinear triangle).
// The caller checks that the weights are non-negative, which is what puts the point inside the hull itself.
function affineWeights(points) {
	if (points.length === 1) {
		return [1];
	}
	// the hull is base + sum(edgeWeight_i * edge_i), with edges running from the first point to the others
	const [base, ...others] = points;
	const edges = others.map(point => subtract(point, base));
	// minimizing |base + sum(edgeWeight_i * edge_i)|^2 gives the normal equations G edgeWeights = -b, where G holds the
	// dot products of the edges and b the dot products of each edge with base; each matrix row is [G row | -b]
	const matrix = edges.map(edgeI => [...edges.map(edgeJ => dot(edgeI, edgeJ)), -dot(edgeI, base)]);
	const edgeWeights = solveLinearSystem(matrix);
	if (!edgeWeights) {
		return null;
	}
	// the base point takes the remaining weight
	return [1 - edgeWeights.reduce((sum, value) => sum + value, 0), ...edgeWeights];
}

// Solves a square linear system given as an augmented matrix [A | b] by Gauss-Jordan elimination with partial pivoting.
// Returns the solution, or null if A is (nearly) singular. Modifies the matrix.
function solveLinearSystem(matrix) {
	const size = matrix.length;
	// largest diagonal entry, used to make the singularity check relative to the problem's size
	const diagonalScale = Math.max(0, ...matrix.map((row, index) => row[index]));
	for (let column = 0; column < size; column++) {
		// pick the row with the largest entry in this column for numerical stability
		let pivotRow = column;
		for (let row = column + 1; row < size; row++) {
			if (Math.abs(matrix[row][column]) > Math.abs(matrix[pivotRow][column])) {
				pivotRow = row;
			}
		}
		// a near zero pivot means the equations are linearly dependent
		if (Math.abs(matrix[pivotRow][column]) <= 1e-12 * (diagonalScale || 1)) {
			return null;
		}
		[matrix[column], matrix[pivotRow]] = [matrix[pivotRow], matrix[column]];
		// clear this column from every other row, leaving the matrix diagonal at the end
		for (let row = 0; row < size; row++) {
			if (row === column) {
				continue;
			}
			const factor = matrix[row][column] / matrix[column][column];
			for (let entry = column; entry <= size; entry++) {
				matrix[row][entry] -= factor * matrix[column][entry];
			}
		}
	}
	return matrix.map((row, index) => row[size] / row[index]);
}
