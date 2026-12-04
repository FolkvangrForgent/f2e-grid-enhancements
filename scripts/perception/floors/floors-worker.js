// Given the compiled module once, then jobs {id, kind, input}, posted back as {id, output}: a lighting job's input is lit (the
// module's lit_floors), the lit paths as a Float64Array (a count, then each path's point count and its coordinates); a mesh
// job's shape is meshed (mesh_source_shape, as crate/mesh-codec.js reads it).
let exports = null;

self.onmessage = async ({data}) => {
	if (data.module) {
		try {
			({exports} = await WebAssembly.instantiate(data.module, {}));
			self.postMessage({ready: true});
		} catch (error) {
			self.postMessage({error: String(error)});
		}
		return;
	}
	const {id, kind, input} = data;
	try {
		const pointer = exports.input_buffer(input.length);
		new Float64Array(exports.memory.buffer, pointer, input.length).set(input);
		const length = kind === 'mesh' ? exports.mesh_source_shape() : exports.lit_floors();
		const output = Float64Array.from(new Float64Array(exports.memory.buffer, exports.output_buffer(), length));
		self.postMessage({id, output}, [output.buffer]);
	} catch (error) {
		self.postMessage({id, error: String(error)});
	}
};
