// A light's shaders measuring distance in 3D. Core's lighting shaders take a fragment's distance from the light in plan
// (dist, from vUvs: the mesh's position normalized to the radius), so the bright and dim radii, the falloff and every animation
// keyed on dist are circles on the floor however high the light is. A light's mesh carries each vertex's drop (aDropValue: how
// far below the light the floor it lies on is, in radii; visualizer/mesh.js), linear across each triangle, so a variant of each
// shader class reads it and takes dist as the distance in 3D. A drop of zero (a light on its floor, or a mesh core made) draws
// as core does. A light drawn by grid spaces adds each vertex's distance offset (aDistanceOffset) to the squared distance, so
// each space is as bright as its centre (grid-spaces.js).

const VERTEX_REWRITES = [
	['attribute float aDepthValue;', 'attribute float aDepthValue;\n  attribute float aDropValue;\n  attribute float aDistanceOffset;'],
	['varying float vDepth;', 'varying float vDepth;\n  varying float vDrop;\n  varying float vDistanceOffset;'],
	['vDepth = aDepthValue;', 'vDepth = aDepthValue;\n      vDrop = aDropValue;\n      vDistanceOffset = aDistanceOffset;']
];
const FRAGMENT_REWRITES = [
	['varying float vDepth;', 'varying float vDepth;\n  varying float vDrop;\n  varying float vDistanceOffset;'],
	['float dist = distance(vUvs, vec2(0.5)) * 2.0;', 'vec2 planOffset = (vUvs - 0.5) * 2.0;\n  float dist = sqrt(max(dot(planOffset, planOffset) + vDrop * vDrop + vDistanceOffset, 0.0));']
];

const rewritten = (source, rewrites) =>
	typeof source === 'string' && rewrites.every(([from]) => source.includes(from)) ? rewrites.reduce((text, [from, to]) => text.replaceAll(from, to), source) : null;

// Both stages or neither: a fragment shader reading vDrop needs the vertex shader to write it.
function sourcesIn3d(Base, shaderClass, options) {
	const vertex = Base._vertexShaderCompatibility.call(shaderClass, options) ?? Base._createVertexShader.call(shaderClass, options);
	const fragment = Base._fragmentShaderCompatibility.call(shaderClass, options) ?? Base._createFragmentShader.call(shaderClass, options);
	const vertexIn3d = rewritten(vertex, VERTEX_REWRITES);
	const fragmentIn3d = vertexIn3d && rewritten(fragment, FRAGMENT_REWRITES);
	return fragmentIn3d ? {vertex: vertexIn3d, fragment: fragmentIn3d} : {vertex, fragment};
}

const variants = new WeakMap();

// The 3D variant of a lighting shader class (the same class, for one already a variant or none).
export function shaderIn3d(Base) {
	if (!Base || Base.isIn3d) {
		return Base;
	}
	let variant = variants.get(Base);
	if (!variant) {
		// core's create takes the sources from these when they give any
		variant = class extends Base {
			static isIn3d = true;

			static _vertexShaderCompatibility(options) {
				return sourcesIn3d(Base, this, options).vertex;
			}

			static _fragmentShaderCompatibility(options) {
				return sourcesIn3d(Base, this, options).fragment;
			}
		};
		Object.defineProperty(variant, 'name', {value: `${Base.name}In3d`});
		variants.set(Base, variant);
	}
	return variant;
}
