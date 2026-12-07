// Light shaders measuring distance in 3D. Core's take dist in plan, so a raised light's radii and animations are flat circles.
// Each vertex carries its floor's drop below the light (aDropValue, in radii), and these variants take dist as the 3D
// distance; a drop of zero draws as core does. aCellDistance (−1 for none), a grid space's distance, is taken as is.

const VERTEX_REWRITES = [
	['attribute float aDepthValue;', 'attribute float aDepthValue;\n  attribute float aDropValue;\n  attribute float aCellDistance;'],
	['varying float vDepth;', 'varying float vDepth;\n  varying float vDrop;\n  varying float vCellDistance;'],
	['vDepth = aDepthValue;', 'vDepth = aDepthValue;\n      vDrop = aDropValue;\n      vCellDistance = aCellDistance;']
];
const FRAGMENT_REWRITES = [
	['varying float vDepth;', 'varying float vDepth;\n  varying float vDrop;\n  varying float vCellDistance;'],
	['float dist = distance(vUvs, vec2(0.5)) * 2.0;', 'float dist = vCellDistance >= 0.0 ? vCellDistance : length(vec3((vUvs - 0.5) * 2.0, vDrop));']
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
